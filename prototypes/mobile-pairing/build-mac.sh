#!/bin/sh
set -eu
cd "$(dirname "$0")"
source_app="${1:-../../apps/macos/build/DerivedData/Build/Products/Debug/Margent.app}"
test -x "$source_app/Contents/Helpers/node"
contents="build/Pairing Host.app/Contents"
mkdir -p "$contents/Helpers" "$contents/MacOS" "$contents/Resources/probe/node_modules"
cp -c "$source_app/Contents/Helpers/node" "$contents/Helpers/node"
pnpm --filter @margent/web build
rsync -a --delete ../../packages/web/dist/ "$contents/Resources/web/"
ditto "$source_app/Contents/Resources/service" "$contents/Resources/service"
cp -RL ../../packages/service/node_modules/ws "$contents/Resources/probe/node_modules/"
cp host.mjs "$contents/Resources/probe/"
swiftc qr.swift -o "$contents/Helpers/pairing-qr"
swiftc -parse-as-library MacHost.swift -o "$contents/MacOS/PairingHost"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.margent.PairingHost</string>
<key>CFBundleExecutable</key><string>PairingHost</string>
<key>CFBundleName</key><string>Margent Pairing Probe</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSLocalNetworkUsageDescription</key><string>Connect to the phone for the pairing experiment.</string>
</dict></plist>
PLIST
codesign --force --sign "${PROBE_SIGN_IDENTITY:--}" "$contents/Helpers/pairing-qr"
codesign --force --sign "${PROBE_SIGN_IDENTITY:--}" "build/Pairing Host.app"
codesign --verify --deep --strict "build/Pairing Host.app"
