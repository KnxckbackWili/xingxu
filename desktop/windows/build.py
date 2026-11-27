"""Build the x64 Windows client with Mono's Roslyn csc or the Windows .NET Framework compiler."""
import argparse
import base64
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from PIL import Image


HERE = Path(__file__).resolve().parent
VERSION = "1.0.3351.48"
PACKAGE = f"https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{VERSION}/microsoft.web.webview2.{VERSION}.nupkg"
# SHA-512 supplied by the NuGet registry for this stable Microsoft.Web.WebView2 SDK.
PACKAGE_DIGEST = "ErHrn+LzurG3RdF8osvwEKYhrlrpBRcKR6U4bXKfQxIlDVpFS9RSrUp/Bae0Jiwmzq0G6e5EqfSgnBbPlFJulA=="
EXECUTABLE = "AGV海外项目管理.exe"
CORE = "Microsoft.Web.WebView2.Core.dll"
FORMS = "Microsoft.Web.WebView2.WinForms.dll"


def build(output, cached_sdk):
    output = output.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        staging = Path(tmp)
        package = cached_sdk or staging / "webview2.nupkg"
        if not cached_sdk:
            subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--retry", "2",
                            "--proto", "=https", "--output", str(package), PACKAGE], check=True)
        digest = base64.b64encode(hashlib.sha512(package.read_bytes()).digest()).decode()
        if digest != PACKAGE_DIGEST:
            raise ValueError("Microsoft.Web.WebView2 package hash mismatch")
        files = {
            "lib/net462/" + CORE: CORE,
            "lib/net462/" + FORMS: FORMS,
            "runtimes/win-x64/native/WebView2Loader.dll": "WebView2Loader.dll",
            "LICENSE.txt": "WebView2-LICENSE.txt",
            "NOTICE.txt": "WebView2-NOTICE.txt",
        }
        with ZipFile(package) as sdk:
            for member, local in files.items():
                (staging / local).write_bytes(sdk.read(member))
        icon = staging / "app.ico"
        with Image.open(HERE.parents[1] / "frontend/public/xingxu-icon-512.png") as image:
            image.convert("RGBA").save(icon, sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])
        manifest = EXECUTABLE + ".manifest"
        shutil.copyfile(HERE / "application.manifest", staging / manifest)
        # Windows reads the executable's manifest before WinForms creates any windows.
        compiler = shutil.which("csc")
        if not compiler and os.name == "nt":
            fallback = Path(os.environ.get("WINDIR", "C:/Windows")) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
            if fallback.is_file():
                compiler = str(fallback)
        if not compiler:
            raise RuntimeError("A csc compiler with -win32manifest support is required to build the desktop client")
        command = [compiler, "-nologo", "-utf8output", "-codepage:65001", "-win32manifest:" + manifest]
        command.extend(["-target:winexe", "-platform:x64", "-optimize+", "-win32icon:app.ico",
                        "-out:" + EXECUTABLE, "-reference:System.Windows.Forms.dll", "-reference:System.Drawing.dll",
                        "-reference:" + CORE, "-reference:" + FORMS, str(HERE / "Xingxu.cs")])
        subprocess.run(command, cwd=staging, check=True)
        shutil.copyfile(HERE / "Xingxu.exe.config", staging / (EXECUTABLE + ".config"))
        archive = staging / "release.zip"
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as release:
            for name in (EXECUTABLE, EXECUTABLE + ".config", manifest, *files.values()):
                release.write(staging / name, name)
        os.replace(archive, output)
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--sdk", type=Path, help="reuse an official NuGet package already downloaded")
    args = parser.parse_args()
    build(args.output, args.sdk)
