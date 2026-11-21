from base64 import b64decode
from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.main import app
from app.services import embedded_preview, file_preview
from test_file_preview import store_file, zipped


# Real single-pixel fixtures keep the tests independent of optional image codecs.
RASTERS = {
    'png': b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYGAAAAAEAAHI6uv5AAAAAElFTkSuQmCC'),
    'gif': b64decode('R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw=='),
    'webp': b64decode('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA='),
    'jpg': b64decode(
        '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a'
        'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIy'
        'MjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIA'
        'AhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAA'
        'AAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ/AB//Z'
    ),
}


@pytest.mark.parametrize('suffix,root', [
    ('.docx', 'word/document.xml'), ('.xlsx', 'xl/workbook.xml'), ('.pptx', 'ppt/presentation.xml')
])
def test_list_only_valid_embedded_rasters(suffix, root, tmp_path):
    prefix = root.split('/')[0] + '/media/'
    entries = [(root, '<main/>')]
    entries.extend((prefix+'图片1.'+ext, data) for ext, data in RASTERS.items())
    first_rejected = len(entries)
    entries.extend([
        (prefix+'图.svg', b'<svg/>'), (prefix+'图.png', b'<svg/>'),
        (prefix+'wrong.jpg', RASTERS['gif']), (prefix+'../extra.png', RASTERS['png']),
        (prefix+'sub/image.png', RASTERS['png']), (prefix+'sub\\image.png', RASTERS['png']),
        (prefix+'a%2fb.png', RASTERS['png']), ('custom/media/image.png', RASTERS['png']),
    ])
    content = zipped(entries)
    with ZipFile(BytesIO(content)) as archive:
        assert embedded_preview.list_preview_images(archive, suffix) == [
            {'index': i, 'name': '图片1.'+ext} for i, ext in enumerate(RASTERS, 1)
        ]
        assert embedded_preview.list_preview_images(archive, '.zip') == []
    path = tmp_path/'blob'
    path.write_bytes(content)
    for i in [*range(first_rejected, len(entries)), -1, 1000]:
        with pytest.raises(HTTPException) as error:
            embedded_preview.embedded_image_response(path, 'test'+suffix, i)
        assert error.value.status_code == 404


@pytest.mark.parametrize('template', [False, True])
def test_open_embedded_photo_rechecks_access_and_cache(client, template):
    blob = zipped([('word/document.xml', '<document/>'), ('word/media/image1.png', RASTERS['png'])])
    uploaded = store_file(client, '点检照片.docx', blob, template)
    preview = client.get(uploaded+'/preview').json()
    assert preview['images'] == [{'index': 1, 'name': 'image1.png'}]
    url = uploaded+'/preview/images/1'
    image = client.get(url)
    assert image.status_code == 200
    assert image.content == RASTERS['png']
    assert image.headers['content-type'] == 'image/png'
    assert image.headers['x-content-type-options'] == 'nosniff'
    assert image.headers['content-length'] == str(len(RASTERS['png']))
    cached = {'If-None-Match': image.headers['etag']}
    assert client.get(url, headers=cached).status_code == 304
    with TestClient(app) as anonymous:
        assert anonymous.get(url, headers=cached).status_code == 401
    assert client.get(uploaded+'/preview/images/0').status_code == 404
    if not template:
        assert client.delete(uploaded).is_success
        assert client.get(url, headers=cached).status_code == 404


def test_image_count_size_and_archive_directory_limits(monkeypatch, tmp_path):
    prefix = 'word/media/'
    content = zipped([('word/document.xml', '<main/>'), (prefix+'big.gif', RASTERS['gif']*100),
                      (prefix+'one.png', RASTERS['png']), (prefix+'two.png', RASTERS['png'])])
    path = tmp_path/'blob'
    path.write_bytes(content)
    monkeypatch.setattr(embedded_preview, 'MAX_IMAGES', 1)
    monkeypatch.setattr(embedded_preview, 'MAX_IMAGE_BYTES', len(RASTERS['png']))
    with ZipFile(BytesIO(content)) as archive:
        assert embedded_preview.list_preview_images(archive, '.docx') == [{'index': 2, 'name': 'one.png'}]
    for index in (1, 3):
        with pytest.raises(HTTPException):
            embedded_preview.embedded_image_response(path, 'test.docx', index)
    monkeypatch.setattr(file_preview, 'MAX_CENTRAL_DIRECTORY', 32)
    with pytest.raises(HTTPException):
        embedded_preview.embedded_image_response(path, 'test.docx', 2)
