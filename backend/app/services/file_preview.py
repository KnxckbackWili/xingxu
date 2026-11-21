"""Bounded read-only previews. Cache only derived data, after each request's ownership checks."""
import codecs
import csv
import hashlib
import io
import os
import selectors
import shutil
import subprocess
import time
import zlib
import struct
from functools import lru_cache
from pathlib import Path
from threading import Lock
from zipfile import BadZipFile, ZipFile

from fastapi import HTTPException
from fastapi.responses import FileResponse, JSONResponse, Response

from app.services.embedded_preview import list_preview_images
from app.services.excel_io import INVALID_EXCEL
from app.services.office_preview import office_sections

TEXT_TYPES = {'.txt', '.log', '.md', '.markdown', '.json', '.jsonl', '.xml', '.yaml', '.yml',
              '.ini', '.conf', '.cfg', '.toml', '.sql', '.properties', '.srt', '.layf'}
OFFICE_TYPES = {'.docx', '.docm', '.xlsx', '.xlsm', '.pptx', '.pptm', '.odt', '.ods', '.odp'}
MAX_TEXT_BYTES = 192 * 1024
MAX_CHARACTERS = 96000
MAX_ARCHIVE_ENTRIES = 5000
MAX_CENTRAL_DIRECTORY = 2 * 1024 * 1024
MAX_RAR_BYTES = 32 * 1024 * 1024
PREVIEW_VERSION = '1'
_cache_locks = [Lock() for _ in range(4)]


def native_mime(head, filename):
    """Validate the container signature, even for assets imported before previews existed."""
    for signature, mime in (
        (b'%PDF-', 'application/pdf'), (b'\x89PNG\r\n\x1a\n', 'image/png'),
        (b'\xff\xd8\xff', 'image/jpeg'), (b'GIF87a', 'image/gif'), (b'GIF89a', 'image/gif'),
        (b'fLaC', 'audio/flac'), (b'ID3', 'audio/mpeg'),
    ):
        if head.startswith(signature):
            return mime
    ext = Path(filename).suffix.lower()
    if head[:4] == b'RIFF':
        return {b'WEBP': 'image/webp', b'WAVE': 'audio/wav'}.get(head[8:12])
    if head[4:8] == b'ftyp':
        brand = head[8:12]
        if brand in (b'avif', b'avis'):
            return 'image/avif'
        if brand == b'M4A ' or ext == '.m4a':
            return 'audio/mp4'
        if brand == b'qt  ':
            return 'video/quicktime'
        if brand in (b'isom', b'iso2', b'iso5', b'iso6', b'mp41', b'mp42', b'avc1', b'M4V ', b'dash'):
            return 'video/mp4'
    if head.startswith(b'OggS'):
        return 'video/ogg' if ext == '.ogv' else 'audio/ogg'
    if head.startswith(b'\x1aE\xdf\xa3') and ext in ('.webm', '.weba') and b'webm' in head:
        return 'audio/webm' if ext == '.weba' else 'video/webm'
    if ext == '.mp3' and len(head) >= 3 and head[0] == 255 and head[1] & 0xe6 == 0xe2:
        return 'audio/mpeg'
    if ext == '.bmp' and head.startswith(b'BM') and head[6:10] == b'\x00' * 4:
        return 'image/bmp'
    return None


def ensure_file(path):
    if not path.is_file():
        raise HTTPException(404, '磁盘上的原文件不存在')


def _etag(row, stat, representation):
    stamp = (PREVIEW_VERSION, representation, row.sha256, stat.st_size, stat.st_mtime_ns, row.filename)
    return '"' + hashlib.sha256(repr(stamp).encode()).hexdigest() + '"'


def _not_modified(request, etag):
    tags = request.headers.get('if-none-match', '').split(',')
    return any(tag.strip().removeprefix('W/') in (etag, '*') for tag in tags)


def original_response(row, path, preview, request):
    ensure_file(path)
    stat = path.stat()
    mime = None
    if preview:
        with path.open('rb') as stream:
            mime = native_mime(stream.read(256), row.filename)
    headers = {'Cache-Control': 'private, no-store', 'Content-Security-Policy': "sandbox"}
    if mime:
        # The browser's PDF renderer must be embeddable by the authenticated, same-origin viewer.
        etag = _etag(row, stat, mime)
        headers.update({'X-Frame-Options': 'SAMEORIGIN', 'ETag': etag, 'Cache-Control': 'private, no-cache',
                        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"})
        if _not_modified(request, etag):
            return Response(status_code=304, headers=headers)
    return FileResponse(path, media_type=mime or row.mime, filename=row.filename, stat_result=stat,
                        content_disposition_type='inline' if mime else 'attachment', headers=headers)


def unsupported(reason):
    return {'kind': 'unsupported', 'reason': reason}


class Sections:
    """Cap both source items and returned characters across a multi-sheet or multi-slide file."""
    def __init__(self):
        self.data = []
        self.remaining = MAX_CHARACTERS
        self.truncated = False

    def full(self):
        return len(self.data) >= 24 or self.remaining <= 0

    def cell(self, value, limit):
        text = '' if value is None else str(value)
        limit = min(limit, self.remaining)
        if len(text) > limit:
            self.truncated = True
        text = text[:limit]
        self.remaining -= len(text)
        return text

    def add(self, title, key, values, limit):
        if self.full():
            self.truncated = True
            return
        items = []
        for index, value in enumerate(values):
            if index >= limit or self.remaining <= 0:
                self.truncated = True
                break
            if key == 'rows':
                if len(value) > 24:
                    self.truncated = True
                items.append([self.cell(cell, 1024) for cell in value[:24]])
            else:
                items.append(self.cell(value, 8192))
        self.data.append({'title': title[:200], key: items})


def decode_text(raw, truncated):
    encodings = ('utf-8-sig', 'gb18030')
    if raw.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
        encodings = ('utf-32',)
    elif raw.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        encodings = ('utf-16',)
    for encoding in encodings:
        try:
            text = codecs.getincrementaldecoder(encoding)().decode(raw, final=not truncated)
        except UnicodeError:
            continue
        if any(ord(c) < 32 and c not in '\t\n\r\f' for c in text):
            break
        return text
    raise ValueError('unrecognized text encoding')


def check_zip_directory(stream):
    # Reject pathological directories before ZipFile allocates a ZipInfo per entry.
    stream.seek(0, 2)
    size = stream.tell()
    stream.seek(max(0, size - 65577))
    tail = stream.read()
    pos = tail.rfind(b'PK\x05\x06')
    if pos < 0 or len(tail) - pos < 22:
        raise BadZipFile()
    entries, directory_size = struct.unpack_from('<HI', tail, pos + 10)
    if entries > MAX_ARCHIVE_ENTRIES or directory_size > MAX_CENTRAL_DIRECTORY or b'PK\x06\x07' == tail[max(0, pos-20):max(0, pos-16)]:
        raise ValueError('archive directory limit')
    stream.seek(0)


def _rar_listing(path, result):
    tool = shutil.which('bsdtar')
    if not tool:
        raise ValueError('RAR directory reader unavailable')
    # The child reads the underlying descriptor. Buffered lookahead would leave its OS offset ahead.
    with path.open('rb', buffering=0) as source:
        if not source.read(8).startswith((b'Rar!\x1a\x07\x00', b'Rar!\x1a\x07\x01\x00')):
            raise ValueError('invalid RAR signature')
        source.seek(0)
        with subprocess.Popen([tool, '-tf', '-'], stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
            output = bytearray()
            deadline = time.monotonic() + 4
            try:
                with selectors.DefaultSelector() as poll:
                    poll.register(proc.stdout, selectors.EVENT_READ)
                    while True:
                        left = deadline - time.monotonic()
                        if left <= 0 or not poll.select(left):
                            raise ValueError('RAR directory timeout')
                        chunk = os.read(proc.stdout.fileno(), 8192)
                        if not chunk:
                            break
                        output.extend(chunk)
                        if len(output) >= 96 * 1024 or output.count(b'\n') > 300:
                            result.truncated = True
                            break
                if not result.truncated and proc.wait(timeout=max(.01, deadline - time.monotonic())):
                    raise ValueError('unreadable RAR directory')
            except subprocess.TimeoutExpired as error:
                raise ValueError('RAR directory timeout') from error
            finally:
                if proc.poll() is None:
                    proc.kill()
    result.add('文件目录', 'lines', output.decode('utf-8', errors='replace').splitlines(), 300)


@lru_cache(maxsize=32)
def describe(path, filename, version):
    suffix = Path(filename).suffix.lower()
    with path.open('rb') as source:
        head = source.read(256)
    mime = native_mime(head, filename)
    if mime:
        kind = 'pdf' if mime == 'application/pdf' else mime.split('/')[0]
        return {'kind': kind, 'mime': mime}
    result = Sections()
    images = []
    try:
        if suffix in TEXT_TYPES or suffix in ('.csv', '.tsv'):
            with path.open('rb') as source:
                raw = source.read(MAX_TEXT_BYTES + 1)
            result.truncated = len(raw) > MAX_TEXT_BYTES
            text = decode_text(raw[:MAX_TEXT_BYTES], result.truncated)
            if suffix in ('.csv', '.tsv'):
                kind = 'spreadsheet'
                delimiter = '\t' if suffix == '.tsv' else ','
                result.add('数据', 'rows', csv.reader(io.StringIO(text), delimiter=delimiter), 120)
            else:
                kind = 'text'
                result.add('正文', 'lines', text.splitlines(), 1200)
        elif suffix in OFFICE_TYPES or suffix == '.zip':
            with path.open('rb') as source:
                check_zip_directory(source)
                with ZipFile(source) as archive:
                    if len(archive.infolist()) > MAX_ARCHIVE_ENTRIES:
                        raise ValueError('archive entry limit')
                    if suffix == '.zip':
                        kind = 'archive'
                        result.add('文件目录', 'lines', (i.filename for i in archive.infolist()), 300)
                    else:
                        kind = office_sections(suffix, archive, result)
                        images = list_preview_images(archive, suffix)
        elif suffix == '.rar':
            if path.stat().st_size > MAX_RAR_BYTES:
                return unsupported('压缩包超出目录预览大小，请下载原文件。')
            kind = 'archive'
            _rar_listing(path, result)
        else:
            return unsupported('此格式暂不支持在线预览，请下载原文件查看。')
    except INVALID_EXCEL + (RuntimeError, NotImplementedError, csv.Error, EOFError, struct.error, zlib.error, OverflowError):
        return unsupported('无法生成预览，文件可能加密、损坏或超出预览限制，请下载原文件。')
    preview = {'kind': kind, 'sections': result.data, 'truncated': result.truncated}
    if images:
        preview['images'] = images
    return preview


def preview_response(row, path, request):
    ensure_file(path)
    stat = path.stat()
    etag = _etag(row, stat, 'description')
    headers = {'ETag': etag, 'Cache-Control': 'private, no-cache'}
    if _not_modified(request, etag):
        return Response(status_code=304, headers=headers)
    with _cache_locks[hash((path, etag)) % len(_cache_locks)]:
        data = describe(path, row.filename, etag)
    return JSONResponse({'filename': row.filename, 'size': stat.st_size, **data}, headers=headers)
