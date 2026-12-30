#!/bin/zsh
# Builds dist/Toss.app and dist/Toss.dmg. Usage: scripts/build.sh [debug|release]
set -euo pipefail
cd "${0:A:h}/.."
mode=${1:-release}
swift build -c $mode --product Toss
app=dist/Toss.app
rm -rf $app
mkdir -p $app/Contents/{MacOS,Resources}
cp "$(swift build -c $mode --show-bin-path)/Toss" $app/Contents/MacOS/
if [[ ! -f dist/Toss.icns || scripts/icon.swift -nt dist/Toss.icns ]]; then
  swift scripts/icon.swift dist/Toss.iconset
  iconutil -c icns dist/Toss.iconset -o dist/Toss.icns
fi
cp dist/Toss.icns $app/Contents/Resources/
cp scripts/Info.plist $app/Contents/
plutil -replace CFBundleShortVersionString -string "$(<VERSION)" $app/Contents/Info.plist
plutil -replace CFBundleVersion -string "$(<VERSION)" $app/Contents/Info.plist
codesign --force --sign "${SIGN_ID:--}" --options runtime $app
if [[ $mode == release ]]; then
  stage=$(mktemp -d)
  cp -R $app $stage/
  ln -s /Applications $stage/Applications
  hdiutil create -quiet -ov -volname Toss -srcfolder $stage -format UDZO dist/Toss.dmg
  rm -r $stage
fi
echo "Built $app"
