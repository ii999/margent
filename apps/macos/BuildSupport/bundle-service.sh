#!/bin/sh
# Builds the service and the web core and copies them, together with the local
# Node.js runtime, into the application bundle. Xcode runs this script as a build
# phase of the Interleaf target, before it signs the application.
#
# Tools are found on PATH unless NODE_BINARY or PNPM_BINARY name them. Both can be
# set in the environment of xcodebuild or as build settings, for example in
# BuildSupport/Local.xcconfig.

set -eu

repo_root=$(cd "${SRCROOT}/../.." && pwd -P)

node_binary=${NODE_BINARY:-$(command -v node || true)}
if [ -z "${node_binary}" ] || [ ! -x "${node_binary}" ]; then
	echo "error: Node.js was not found. Put node on PATH or set NODE_BINARY to its absolute path." >&2
	exit 1
fi
# Resolves version-manager shims and symbolic links to the binary itself.
node_binary=$("${node_binary}" -p 'process.execPath')

pnpm_binary=${PNPM_BINARY:-$(command -v pnpm || true)}
if [ -z "${pnpm_binary}" ] || [ ! -x "${pnpm_binary}" ]; then
	echo "error: pnpm was not found. Put pnpm on PATH or set PNPM_BINARY to its absolute path." >&2
	exit 1
fi

# pnpm and the build tools it runs start node from PATH.
PATH="$(dirname "${node_binary}"):${PATH}"
export PATH

"${pnpm_binary}" --dir "${repo_root}" --filter @interleaf/service --filter @interleaf/web build

contents="${TARGET_BUILD_DIR}/${CONTENTS_FOLDER_PATH}"
resources="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}"
mkdir -p "${contents}/Helpers" "${resources}/service" "${resources}/web"

rsync -a --delete "${repo_root}/packages/web/dist/" "${resources}/web/"
cp "${repo_root}/packages/service/dist/service.mjs" "${resources}/service/service.mjs"
# The verifier of rewritten code listings runs the TypeScript compiler beside service.mjs. Only the
# compiler, its command-line entry, and the standard library declarations are needed.
typescript_dir=$(cd "${repo_root}/node_modules/typescript" && pwd -P)
rsync -a --delete \
	--exclude 'lib/*/' --exclude 'lib/*tsserver*' --exclude 'lib/typingsInstaller.js' \
	--exclude 'lib/_typingsInstaller.js' --exclude 'lib/watchGuard.js' \
	"${typescript_dir}/" "${resources}/service/typescript/"
# A clone shares storage with the source until codesign rewrites the copy.
# clonefile(2) does not replace an existing file, so the previous copy goes first.
rm -f "${contents}/Helpers/node"
cp -c "${node_binary}" "${contents}/Helpers/node"
chmod 755 "${contents}/Helpers/node"
# The verifier finds the helper that ends a verification's leftover processes beside node.
cp "${repo_root}/packages/service/dist/interleaf-sandbox-sweep" "${contents}/Helpers/interleaf-sandbox-sweep"
chmod 755 "${contents}/Helpers/interleaf-sandbox-sweep"

# The nested runtime and the sweep helper are signed on their own, with the hardened
# runtime, before Xcode signs the application around them.
if [ "${CODE_SIGNING_ALLOWED:-NO}" = "YES" ]; then
	identity=${EXPANDED_CODE_SIGN_IDENTITY:--}
	if [ "${identity}" = "-" ]; then
		timestamp=--timestamp=none
	else
		timestamp=--timestamp
	fi
	codesign --force --sign "${identity}" --options runtime "${timestamp}" \
		--entitlements "${SRCROOT}/BuildSupport/node.entitlements" \
		"${contents}/Helpers/node"
	codesign --force --sign "${identity}" --options runtime "${timestamp}" \
		"${contents}/Helpers/interleaf-sandbox-sweep"
fi
