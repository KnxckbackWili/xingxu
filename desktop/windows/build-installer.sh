#!/bin/sh
# Build a per-user installer from the Windows portable distribution.
set -eu
if [ "$#" -ne 2 ]; then
  echo "Usage: $0 portable.zip output.exe" >&2
  exit 1
fi
root=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/payload"
python3 - "$1" "$work" "$root/../../frontend/public/xingxu-icon-512.png" <<'PY'
from pathlib import Path
import shutil
import sys
from zipfile import ZipFile
from PIL import Image

work = Path(sys.argv[2])
with Image.open(sys.argv[3]) as image:
    image.convert("RGBA").save(work / "app.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])
names = []
with ZipFile(sys.argv[1]) as archive:
    for member in archive.infolist():
        name = member.filename
        if member.is_dir():
            continue
        # The portable app is flat. Only its distribution files are removed on uninstall.
        if Path(name).name != name or not name or any(c in name for c in ('"', '$', '\\', '\n', '\r', ':')):
            raise SystemExit(f"Unexpected filename: {name!r}")
        with archive.open(member) as source, (work / "payload" / name).open("xb") as dest:
            shutil.copyfileobj(source, dest)
        names.append(name)
if "AGV海外项目管理.exe" not in names or "WebView2Loader.dll" not in names:
    raise SystemExit("Missing desktop executable or WebView2 loader")
(work / "remove.nsh").write_text(''.join(f'Delete "$INSTDIR\\{name}"\n' for name in names), encoding="utf-8")
PY
output=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
makensis "-DPAYLOAD=$work/payload" "-DREMOVE_PAYLOAD=$work/remove.nsh" \
  "-DAPP_ICON=$work/app.ico" "-DOUTPUT=$output" "$root/installer.nsi"
