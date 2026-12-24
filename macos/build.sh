#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root"

if [[ "$(uname -s)" != Darwin ]]; then
  echo 'Сборка .app доступна в macOS.' >&2
  exit 1
fi

if [[ ! -x node_modules/.bin/install-electron ]]; then
  npm ci
fi
electron_app="node_modules/electron/dist/Electron.app"
if [[ ! -d "$electron_app" ]]; then
  node_modules/.bin/install-electron
fi

output="$root/build/macos"
name="Board’o’Check"
mkdir -p "$output"
staging="$(mktemp -d "$output/.pack.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
bundle="$staging/$name.app"
ditto "$electron_app" "$bundle"

info="$bundle/Contents/Info.plist"
plist() { /usr/libexec/PlistBuddy -c "$1" "$info"; }
plist "Set :CFBundleName $name"
plist "Add :CFBundleDisplayName string $name" 2>/dev/null || plist "Set :CFBundleDisplayName $name"
plist 'Set :CFBundleIdentifier com.boardocheck.desktop'
version="$(node -p "require('./package.json').version")"
plist "Set :CFBundleShortVersionString $version"
plist "Set :CFBundleVersion $(date -u +%Y%m%d.%H%M%S)"
plist "Set :CFBundleIconFile AppIcon.icns"

resources="$bundle/Contents/Resources"
mkdir -p "$resources/app" "$resources/ru.lproj"
cp macos/{main,preload,boardFolders,boardDrag}.cjs "$resources/app/"
source_icon="$root/Icon.svg"
iconset="$staging/AppIcon.iconset"
mkdir "$iconset"
node --input-type=module - "$source_icon" "$staging/icon.svg" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const [source, output] = process.argv.slice(2)
const svg = readFileSync(source, 'utf8').trim().replace(/^<\?xml[^>]*>\s*/, '')
writeFileSync(output, `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><clipPath id="icon-mask"><rect x="100" y="100" width="824" height="824" rx="196"/></clipPath></defs>
  <g clip-path="url(#icon-mask)">
    ${svg.replace(/<svg\b[^>]*>/, '<svg x="100" y="100" width="824" height="824" viewBox="0 0 512 512">')}
  </g>
</svg>`)
JS
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=""
    if [[ "$scale" == 2 ]]; then suffix="@2x"; fi
    pixels=$((size * scale))
    rsvg-convert -w "$pixels" -h "$pixels" "$staging/icon.svg" -o "$iconset/icon_${size}x${size}${suffix}.png"
  done
done
iconutil -c icns "$iconset" -o "$resources/AppIcon.icns"
cp "$iconset/icon_512x512.png" "$resources/dock-icon.png"
rsvg-convert -w 64 -h 64 "$source_icon" -o "$staging/favicon.png"
cp "$resources/AppIcon.icns" macos/AppIcon.icns
cp "$staging/favicon.png" public/favicon.png
printf '{"name":"board-o-check","productName":"Board’o’Check","main":"main.cjs","version":"%s"}\n' "$version" > "$resources/app/package.json"
printf '%s\n' "$root" > "$resources/project-root"
printf '"CFBundleName" = "%s";\n"CFBundleDisplayName" = "%s";\n' "$name" "$name" > "$resources/ru.lproj/InfoPlist.strings"

codesign --force --deep --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
if [[ -d "$output/$name.app" ]]; then
  mv "$output/$name.app" "$staging/previous.app"
fi
mv "$bundle" "$output/"
printf '%s\n' "$output/$name.app"
