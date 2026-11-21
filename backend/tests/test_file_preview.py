from datetime import date
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook

from app.main import app
from app.services.file_preview import describe


def zipped(entries):
    output = BytesIO()
    with ZipFile(output, 'w', ZIP_DEFLATED) as archive:
        for name, body in entries:
            archive.writestr(name, body)
    return output.getvalue()


def store_file(client, name, body, template=False):
    if template:
        tid = client.post('/api/templates', json={'name': '资料库'}).json()['id']
        path = f'/api/templates/{tid}/assets'
    else:
        pid = client.post('/api/projects', json={'name': '预览项目'}).json()['id']
        path = f'/api/projects/{pid}/files'
    upload = client.post(path, files={'file': (name, body)})
    assert upload.is_success, upload.text
    fid = upload.json()['id']
    return f'/api/template-assets/{fid}' if template else f'/api/files/{fid}'


@pytest.mark.parametrize('template', [False, True])
def test_native_auth_range_and_cache(client, template):
    data = b'%PDF-1.7' + b' ' * 128
    path = store_file(client, '资料.pdf', data, template)
    response = client.get(path+'/preview')
    assert response.json() == {'kind':'pdf', 'mime':'application/pdf', 'filename':'资料.pdf', 'size':len(data)}
    assert response.headers['cache-control'] == 'private, no-cache'
    conditional = {'If-None-Match':response.headers['etag']}
    assert client.get(path+'/preview', headers=conditional).status_code == 304
    with TestClient(app) as anonymous:
        assert anonymous.get(path+'/preview', headers=conditional).status_code == 401
    part = client.get(path+'?preview=true', headers={'Range':'bytes=0-7'})
    assert part.status_code == 206 and part.content == b'%PDF-1.7'
    assert client.get(path+'?preview=true', headers={'If-None-Match':part.headers['etag']}).status_code == 304
    assert part.headers['x-frame-options'] == 'SAMEORIGIN'
    assert 'sandbox' not in part.headers['content-security-policy']
    assert client.get(path).headers['content-disposition'].startswith('attachment')
    if not template:
        assert client.delete(path).is_success
        assert client.get(path+'/preview', headers=conditional).status_code == 404


def test_modern_office_and_cache(client):
    body = zipped([('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>参数记录</w:t></w:r></w:p></w:body></w:document>')])
    path = store_file(client, '资料.docx', body)
    first = client.get(path+'/preview').json()
    assert first['kind'] == 'document' and first['sections'][0]['lines'] == ['参数记录']
    hits = describe.cache_info().hits
    assert client.get(path+'/preview').json() == first and describe.cache_info().hits > hits
    wb = Workbook()
    wb.active.title = '车辆'
    wb.active.append(['额定载荷', 1200, date(2026,11,20)])
    output = BytesIO()
    wb.save(output)
    s = client.get(store_file(client, '核对.xlsx', output.getvalue(), template=True)+'/preview').json()
    assert s['kind'] == 'spreadsheet' and s['sections'][0]['title'] == '车辆'
    assert s['sections'][0]['rows'][0][:2] == ['额定载荷','1200'] and s['sections'][0]['rows'][0][2].startswith('2026-11-20')
    deck = zipped([
        ('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId r:id="r3"/></p:sldIdLst></p:presentation>'),
        ('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r3" Type="office/slide" Target="slides/slide3.xml"/></Relationships>'),
        ('ppt/slides/slide3.xml', '<slide xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>现场概况</a:t></a:r></a:p></slide>'),
    ])
    p = client.get(store_file(client,'图册.pptx',deck)+'/preview').json()
    assert p['sections'] == [{'title':'第 1 页','lines':['现场概况']}]


def test_text_archives_limits_and_fallback(client):
    csv = client.get(store_file(client,'表格.csv','车号,数量\n甲,2\n'.encode('gb18030'))+'/preview').json()
    assert csv['sections'][0]['rows'] == [['车号','数量'],['甲','2']]
    text = client.get(store_file(client,'服务器.log',b'abc\n'*90000)+'/preview').json()
    assert text['kind'] == 'text' and text['truncated'] and len(text['sections'][0]['lines']) == 1200
    archive = zipped([('资料/说明.txt', '验收')])
    listed = client.get(store_file(client,'记录.zip',archive)+'/preview').json()
    assert listed['sections'] == [{'title':'文件目录','lines':['资料/说明.txt']}]
    for filename, raw in [('坏.docx', b'broken'), ('设计.dwg', b'AC1027'), ('未知.png', b'<html>'),
                          ('超大.docx', zipped([('word/document.xml', b'x'*(5*1024*1024+1))]))]:
        path = store_file(client, filename, raw)
        assert client.get(path+'/preview').json()['kind'] == 'unsupported'
        assert client.get(path+'?preview=1').headers['content-disposition'].startswith('attachment')


def test_native_av_types_are_verified(client):
    data = b'RIFF' + bytes(4) + b'WAVE' + bytes(64)
    path = store_file(client, '录音.wav', data)
    assert client.get(path+'/preview').json()['kind'] == 'audio'
    assert client.get(path+'?preview=1').headers['content-type'] == 'audio/wav'
    fake = store_file(client, '假视频.mp4', b'not media')
    assert client.get(fake+'/preview').json()['kind'] == 'unsupported'


def test_streaming_workbook_preserves_middle_blanks_without_phantom_columns(client):
    wb = Workbook(write_only=True)
    sheet = wb.create_sheet('简表')
    sheet.append(['第一列', '第二列'])
    sheet.append([])
    sheet.append([None, 0, None])
    sheet.append([])
    output = BytesIO()
    wb.save(output)
    path = store_file(client, '简表.xlsx', output.getvalue())
    result = client.get(path+'/preview').json()
    assert result['sections'] == [{'title':'简表', 'rows':[['第一列','第二列'],[],['','0']]}]
    assert result['truncated'] is False


def test_rar_directory_lists_members_without_extracting(tmp_path):
    import shutil
    import struct
    import zlib
    from app.services.file_preview import describe
    if not shutil.which('bsdtar'):
        pytest.skip('RAR directory listing requires libarchive-tools')
    def header(kind, flags, fields):
        raw = struct.pack('<BHH', kind, flags, 7+len(fields)) + fields
        return struct.pack('<H', zlib.crc32(raw) & 0xffff) + raw
    name, content = b'note.txt', b'hello'
    member = struct.pack('<IIBIIBBHI', len(content), len(content), 3, zlib.crc32(content),
                         0, 20, 48, len(name), 0o100644) + name
    archive = tmp_path / 'archive'
    archive.write_bytes(b'Rar!\x1a\x07\x00' + header(0x73, 0, bytes(6)) +
                        header(0x74, 0x8000, member) + content + header(0x7b, 0, b''))
    result = describe(archive, '样例.rar', 'v1')
    assert result['kind'] == 'archive' and result['sections'][0]['lines'] == ['note.txt']
    assert list(tmp_path.iterdir()) == [archive]
