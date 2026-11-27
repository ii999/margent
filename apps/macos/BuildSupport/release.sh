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

work=$(mktemp -d)
trap 'rm -rf "${work}"' EXIT

# Refuses code that would not run on Apple silicon.
check_arm64() {
	archs=$(lipo -archs "$1") || fail "lipo could not read $1."
	printf '%s\n' "${archs}" | tr ' ' '\n' | grep -qxE 'arm64e?' || fail "$1 has no arm64 code."
}

# Refuses a runtime that would not start on another Mac or on Apple silicon.
check_runtime() {
	runtime=$1
	check_arm64 "${runtime}"
	linkage=$(otool -L -arch arm64 "${runtime}") || fail "otool could not read ${runtime}."
	for library in $(printf '%s\n' "${linkage}" | awk 'NR > 1 { print $1 }'); do
		case "${library}" in
		/usr/lib/* | /System/*) ;;
		*) fail "${runtime} links to ${library}, which another Mac lacks. Use an official build of nodejs.org." ;;
		esac
	done
}

# Prints the value of the entitlement $2 of the code $1, or nothing when the code lacks it.
entitlement() {
	plist="${work}/entitlements.plist"
	codesign -d --entitlements - --xml "$1" >"${plist}" 2>/dev/null || fail "codesign could not read the entitlements of $1."
	[ -s "${plist}" ] || return 0
	/usr/libexec/PlistBuddy -c "Print :$2" "${plist}" 2>/dev/null || true
}

# Prints every Mach-O file of the bundle $1: its executables, libraries, and native modules.
mach_o_files() {
	find "$1" -type f \( -perm -u+x -o -name '*.dylib' -o -name '*.node' \) -print |
		while IFS= read -r file; do
			case "$(file -b "${file}")" in
			Mach-O*) printf '%s\n' "${file}" ;;
			esac
		done
}

# Checks the signed, notarized application $1: its code, its signatures, and its runtime.
check_application() {
	checked=$1
	[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "${checked}/Contents/Info.plist")" = "${version}" ] ||
		fail "${checked} does not carry the version ${version}."
	mach_o_files "${checked}" >"${work}/mach-o"
	[ -s "${work}/mach-o" ] || fail "${checked} holds no code."
	while IFS= read -r code; do
		check_arm64 "${code}"
	done <"${work}/mach-o"
	check_runtime "${checked}/Contents/Helpers/node"
	codesign --verify --deep --strict --verbose=2 "${checked}"
	for code in "${checked}" "${checked}/Contents/Helpers/node" "${checked}/Contents/Helpers/interleaf-sandbox-sweep"; do
		signature=$(codesign -dv "${code}" 2>&1) || fail "codesign could not read the signature of ${code}."
		printf '%s\n' "${signature}" | grep -q "^TeamIdentifier=${DEVELOPER_ID_TEAM}$" || fail "${code} is not signed by team ${DEVELOPER_ID_TEAM}."
		printf '%s\n' "${signature}" | grep -q "flags=.*runtime" || fail "${code} is not signed with the hardened runtime."
		[ "$(entitlement "${code}" com.apple.security.get-task-allow)" != true ] ||
			fail "${code} allows a debugger to attach, which notarization refuses."
	done
	[ "$(entitlement "${checked}/Contents/Helpers/node" com.apple.security.cs.allow-jit)" = true ] ||
		fail "The bundled runtime lacks the entitlement com.apple.security.cs.allow-jit."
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

check_application "${app}"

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

# The archive is what readers download, so it is checked as they will receive it.
mkdir "${work}/extracted"
ditto -x -k "${out}/${archive}" "${work}/extracted"
extracted="${work}/extracted/Interleaf.app"
check_application "${extracted}"
xcrun stapler validate "${extracted}"
spctl --assess --type execute --verbose=2 "${extracted}"
expected_node=$("${node_binary}" --version)
[ "$("${extracted}/Contents/Helpers/node" --version)" = "${expected_node}" ] ||
	fail "The bundled runtime of the archive does not run as Node.js ${expected_node}."
node scripts/check-release.mjs --notes "${tag}" >"${out}/notes.md"
echo "Wrote ${out}/${archive}, its SHA-256 sum, and notes.md."
