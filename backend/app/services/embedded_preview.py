"""Read raster images from Office packages without unpacking user files to disk."""
import os
import re
import stat
import zlib
from collections import Counter
from pathlib import Path
from tempfile import SpooledTemporaryFile
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

from fastapi import HTTPException
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask

OFFICE_PARTS = {
    '.docx': ('word/document.xml', 'word/media/'),
    '.docm': ('word/document.xml', 'word/media/'),
    '.xlsx': ('xl/workbook.xml', 'xl/media/'),
    '.xlsm': ('xl/workbook.xml', 'xl/media/'),
    '.pptx': ('ppt/presentation.xml', 'ppt/media/'),
    '.pptm': ('ppt/presentation.xml', 'ppt/media/'),
}
RASTER_TYPES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
                '.gif': 'image/gif', '.webp': 'image/webp'}
MAX_IMAGES = 64
MAX_IMAGE_BYTES = 16 * 1024 * 1024
CHUNK_SIZE = 64 * 1024
SAFE_BASENAME = re.compile(r'[\w -][\w .()\-]{0,180}')
BAD_IMAGE = (ValueError, BadZipFile, OSError, EOFError, RuntimeError, zlib.error)


def _candidates(archive, suffix):
    from app.services.file_preview import MAX_ARCHIVE_ENTRIES

    package = OFFICE_PARTS.get(suffix)
    members = archive.infolist()
    if not package or len(members) > MAX_ARCHIVE_ENTRIES:
        return
    main_part, prefix = package
    counts = Counter(entry.filename for entry in members)
    if counts[main_part] != 1:
        return
    found = 0
    for index, entry in enumerate(members):
        if not entry.filename.startswith(prefix):
            continue
        name = entry.filename[len(prefix):]
        mime = RASTER_TYPES.get(Path(name).suffix.lower())
        if (not mime or not SAFE_BASENAME.fullmatch(name) or '..' in name
                or entry.orig_filename != entry.filename or counts[entry.filename] != 1
                or not 0 < entry.file_size <= MAX_IMAGE_BYTES
                or not 0 < entry.compress_size <= MAX_IMAGE_BYTES + CHUNK_SIZE
                or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                or entry.flag_bits & 1
                or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)):
            continue
        yield index, entry, name, mime
        found += 1
        if found >= MAX_IMAGES:
            break


def _valid_header(head, name, mime):
    from app.services.file_preview import native_mime

    return native_mime(head, name) == mime


def list_preview_images(archive, suffix):
    """The opaque indices identify members directly, even when a sibling image is invalid."""
    images = []
    for index, entry, name, mime in _candidates(archive, suffix):
        try:
            with archive.open(entry) as member:
                valid = _valid_header(member.read(32), name, mime)
        except BAD_IMAGE:
            continue
        if valid:
            images.append({'index': index, 'name': name})
    return images


def _stream_image(spool):
    with spool:
        while chunk := spool.read(CHUNK_SIZE):
            yield chunk


def _checked_image(archive, entry, name, mime, headers):
    # Check the complete member including its CRC before sending successful response headers.
    # Large images spill to a temporary file, released as soon as the response ends.
    spool = SpooledTemporaryFile(max_size=1024 * 1024)
    try:
        with archive.open(entry) as member:
            head = member.read(32)
            if not _valid_header(head, name, mime):
                raise ValueError('invalid image signature')
            spool.write(head)
            while chunk := member.read(CHUNK_SIZE):
                if spool.tell() + len(chunk) > entry.file_size:
                    raise ValueError('invalid image size')
                spool.write(chunk)
        if spool.tell() != entry.file_size:
            raise ValueError('incomplete image')
        spool.seek(0)
        return StreamingResponse(_stream_image(spool), media_type=mime, headers={
            **headers, 'Content-Length': str(entry.file_size), 'Content-Disposition': 'inline',
            'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
        }, background=BackgroundTask(spool.close))
    except BaseException:
        spool.close()
        raise


def embedded_image_response(path, filename, index, request=None):
    """Serve one bounded member. File routes must authorize its parent before calling."""
    from app.services.file_preview import check_zip_directory

    suffix = Path(filename).suffix.lower()
    if suffix in OFFICE_PARTS and index >= 0:
        try:
            with path.open('rb') as source:
                check_zip_directory(source)
                with ZipFile(source) as archive:
                    for ordinal, entry, name, mime in _candidates(archive, suffix):
                        if index != ordinal:
                            continue
                        mtime = os.fstat(source.fileno()).st_mtime_ns
                        tag = f'"img-{mtime:x}-{entry.CRC:x}-{entry.file_size:x}-{index:x}"'
                        headers = {'ETag': tag, 'Cache-Control': 'private, no-cache'}
                        if request is not None:
                            tags = request.headers.get('if-none-match', '').split(',')
                            if any(t.strip().removeprefix('W/') == tag for t in tags):
                                return Response(status_code=304, headers=headers)
                        return _checked_image(archive, entry, name, mime, headers)
        except BAD_IMAGE:
            pass
    raise HTTPException(404, '此图片无法预览')
