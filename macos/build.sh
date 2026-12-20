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
plist "Set :CFBundleVersion $version"

resources="$bundle/Contents/Resources"
mkdir -p "$resources/app" "$resources/en.lproj" "$resources/ru.lproj"
cp macos/main.cjs "$resources/app/"
cp macos/AppIcon.icns "$resources/electron.icns"
sips -s format png -z 512 512 macos/AppIcon.icns --out "$resources/dock-icon.png" >/dev/null
printf '{"name":"board-o-check","productName":"Board’o’Check","main":"main.cjs","version":"%s"}\n' "$version" > "$resources/app/package.json"
printf '%s\n' "$root" > "$resources/project-root"
printf '"CFBundleName" = "Board’o’Check";\n"CFBundleDisplayName" = "Board’o’Check";\n' > "$resources/en.lproj/InfoPlist.strings"
printf '"CFBundleName" = "Бардачок";\n"CFBundleDisplayName" = "Бардачок";\n' > "$resources/ru.lproj/InfoPlist.strings"

codesign --force --deep --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
if [[ -d "$output/$name.app" ]]; then
  mv "$output/$name.app" "$staging/previous.app"
fi
mv "$bundle" "$output/"
printf '%s\n' "$output/$name.app"
