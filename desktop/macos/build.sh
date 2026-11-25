#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:?Usage: build.sh OUTPUT_DIRECTORY}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/xingxu-mac.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
bundle="$tmp/volume/行序.app/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources" "$tmp/App.iconset"
for arch in arm64 x86_64; do
    xcrun swiftc -swift-version 5 -parse-as-library -O -target "$arch-apple-macos12.0" \
        -framework AppKit -framework WebKit "$here/main.swift" "$here/Downloads.swift" -o "$tmp/Xingxu-$arch"
done
xcrun lipo -create "$tmp/Xingxu-arm64" "$tmp/Xingxu-x86_64" -output "$bundle/MacOS/Xingxu"
cp "$here/Info.plist" "$bundle/Info.plist"
icon="$here/../../frontend/public/xingxu-icon-512.png"
for pixels in 16 32 128 256 512; do
    sips -s format png -z "$pixels" "$pixels" "$icon" --out "$tmp/App.iconset/icon_${pixels}x${pixels}.png" >/dev/null
    doubled=$(( pixels * 2 ))
    sips -s format png -z "$doubled" "$doubled" "$icon" --out "$tmp/App.iconset/icon_${pixels}x${pixels}@2x.png" >/dev/null
done
iconutil -c icns "$tmp/App.iconset" -o "$bundle/Resources/Xingxu.icns"
codesign --force --sign "${MAC_SIGN_IDENTITY:--}" --options runtime "$tmp/volume/行序.app"
codesign --verify --strict --all-architectures "$tmp/volume/行序.app"
plutil -lint "$bundle/Info.plist"
for arch in arm64 x86_64; do
    xcrun lipo "$bundle/MacOS/Xingxu" -verify_arch "$arch"
done
ln -s /Applications "$tmp/volume/Applications"
hdiutil create -quiet -fs HFS+ -format UDZO -volname "行序" -srcfolder "$tmp/volume" "$tmp/client.dmg"
hdiutil verify "$tmp/client.dmg" >/dev/null
mv "$tmp/client.dmg" "$out/行序-macOS-通用版.dmg"
echo "$out/行序-macOS-通用版.dmg"
