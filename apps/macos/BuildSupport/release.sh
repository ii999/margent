#!/bin/sh
# Builds, signs, notarizes, and archives a release of Interleaf for macOS.
#
#   apps/macos/BuildSupport/release.sh v1.2.3
#
# Runs on a clean checkout of the tag. It needs:
#   DEVELOPER_ID_TEAM   the team ID of the Developer ID Application certificate in the keychain
#   NOTARY_PROFILE      the keychain profile that `xcrun notarytool store-credentials` created
# and, like the build, node and pnpm on PATH or NODE_BINARY and PNPM_BINARY. The bundled Node.js
# binary has to be an official build of nodejs.org for arm64, which links only to system libraries.
#
# It writes Interleaf-<version>.zip, its SHA-256 sum, and the release notes from the changelog to
# apps/macos/build/release/. Publishing the release on GitHub is a separate step.

set -eu

fail() {
	echo "error: $*" >&2
	exit 1
}

[ $# -eq 1 ] || fail "usage: release.sh v<major>.<minor>.<patch>"
tag=$1
script_dir=$(cd "$(dirname "$0")" && pwd -P)
repo_root=$(cd "${script_dir}/../../.." && pwd -P)
version=${tag#v}
out="${repo_root}/apps/macos/build/release"
derived="${repo_root}/apps/macos/build/ReleaseDerivedData"
app="${derived}/Build/Products/Release/Interleaf.app"

[ -n "${DEVELOPER_ID_TEAM:-}" ] || fail "Set DEVELOPER_ID_TEAM to the team ID of the Developer ID Application certificate."
[ -n "${NOTARY_PROFILE:-}" ] || fail "Set NOTARY_PROFILE to a keychain profile made with xcrun notarytool store-credentials."

cd "${repo_root}"
node scripts/check-release.mjs "${tag}"
[ -z "$(git status --porcelain)" ] || fail "The checkout has uncommitted changes."
[ "$(git rev-parse HEAD)" = "$(git rev-parse "${tag}^{commit}")" ] || fail "HEAD is not the commit of ${tag}."
security find-identity -v -p codesigning | grep -q "Developer ID Application: .*(${DEVELOPER_ID_TEAM})" ||
	fail "The keychain has no Developer ID Application certificate of team ${DEVELOPER_ID_TEAM}."

# Refuses a runtime that would not start on another Mac or on Apple silicon.
check_runtime() {
	runtime=$1
	lipo -archs "${runtime}" | tr ' ' '\n' | grep -qx arm64 || fail "${runtime} has no arm64 code."
	otool -L "${runtime}" | tail -n +2 | while read -r library _; do
		case "${library}" in
		/usr/lib/* | /System/*) ;;
		*) fail "${runtime} links to ${library}, which another Mac lacks. Use an official build of nodejs.org." ;;
		esac
	done
}

node_binary=${NODE_BINARY:-$(command -v node || true)}
[ -n "${node_binary}" ] || fail "Node.js was not found. Put node on PATH or set NODE_BINARY."
check_runtime "$("${node_binary}" -p 'process.execPath')"

rm -rf "${derived}" "${out}"
mkdir -p "${out}"
xcodebuild -project apps/macos/Interleaf.xcodeproj -scheme Interleaf -configuration Release \
	-derivedDataPath "${derived}" \
	CODE_SIGN_IDENTITY="Developer ID Application" \
	DEVELOPMENT_TEAM="${DEVELOPER_ID_TEAM}" \
	CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO \
	OTHER_CODE_SIGN_FLAGS="--timestamp --options=runtime" \
	build

[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${app}/Contents/Info.plist")" = "${version}" ] ||
	fail "The built application does not carry the version ${version}."
check_runtime "${app}/Contents/Helpers/node"
codesign --verify --deep --strict --verbose=2 "${app}"
for code in "${app}" "${app}/Contents/Helpers/node" "${app}/Contents/Helpers/interleaf-sandbox-sweep"; do
	codesign -dv "${code}" 2>&1 | grep -q "TeamIdentifier=${DEVELOPER_ID_TEAM}" || fail "${code} is not signed by team ${DEVELOPER_ID_TEAM}."
	codesign -dv "${code}" 2>&1 | grep -q "flags=.*runtime" || fail "${code} is not signed with the hardened runtime."
	if codesign -d --entitlements - "${code}" 2>/dev/null | grep -q "get-task-allow"; then
		fail "${code} allows a debugger to attach, which notarization refuses."
	fi
done
codesign -d --entitlements - "${app}/Contents/Helpers/node" 2>/dev/null | grep -q "com.apple.security.cs.allow-jit" ||
	fail "The bundled runtime lacks the entitlement com.apple.security.cs.allow-jit."

submission="${out}/Interleaf-${version}-notarization.zip"
ditto -c -k --keepParent "${app}" "${submission}"
xcrun notarytool submit "${submission}" --keychain-profile "${NOTARY_PROFILE}" --wait ||
	fail "Notarization did not accept the application; xcrun notarytool log <submission ID> --keychain-profile ${NOTARY_PROFILE} shows why."
rm -f "${submission}"
xcrun stapler staple "${app}"
xcrun stapler validate "${app}"
spctl --assess --type execute --verbose=2 "${app}"

archive="Interleaf-${version}.zip"
ditto -c -k --keepParent "${app}" "${out}/${archive}"
(cd "${out}" && shasum -a 256 "${archive}" >"${archive}.sha256")
node scripts/check-release.mjs --notes "${tag}" >"${out}/notes.md"
echo "Wrote ${out}/${archive}, its SHA-256 sum, and notes.md."
