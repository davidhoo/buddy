#!/usr/bin/env bash
set -euo pipefail

# The workflow builds with the signing key, then publishes without it.
VERSION="${1:?Usage: release.sh vX.Y.Z --check|--build|--publish}"
MODE="${2:?Specify --check, --build or --publish}"
GITHUB_REPO=davidhoo/buddy
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }

[[ "$VERSION" =~ ^v[0-9]+[.][0-9]+[.][0-9]+$ ]] || fail "Invalid version: $VERSION"
PACKAGE_VERSION="${VERSION#v}"
[[ "$(node -p "require('./package.json').version")" == "$PACKAGE_VERSION" ]] || fail "package.json version mismatch"
bash scripts/release-notes.sh "$PACKAGE_VERSION" CHANGELOG.md >/dev/null

if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  [[ "$GITHUB_REPOSITORY" == "$GITHUB_REPO" ]] || fail "Unexpected repository"
  [[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]] || fail "Unexpected checkout"
  if [[ "$GITHUB_REF" != refs/heads/main ]]; then
    [[ "$GITHUB_REF" == "refs/tags/$VERSION" ]] || fail "Tag does not match package.json"
    [[ "$(git rev-parse "$GITHUB_REF^{commit}")" == "$GITHUB_SHA" ]] || fail "Tag moved"
  fi
  [[ "$MODE" != --publish || "$GITHUB_REF" == "refs/tags/$VERSION" ]] || fail "Publishing requires a version tag"
  git merge-base --is-ancestor HEAD refs/remotes/origin/main || fail "Commit must be on main"
fi

case "$MODE" in
  --check) exit 0 ;;
  --publish)
    [[ "${GITHUB_ACTIONS:-}" == true ]] || fail "Publishing requires a version tag on Actions"
    remote_sha="$(gh api "repos/$GITHUB_REPO/commits/$VERSION" --jq .sha)"
    [[ "$remote_sha" == "$GITHUB_SHA" ]] || fail "Remote tag changed"
    latest="$(gh api "repos/$GITHUB_REPO/releases/latest" --jq .tag_name)"
    node - "$VERSION" "$latest" <<'NODE'
const [next, current] = process.argv.slice(2)
if (!/^v[0-9]+[.][0-9]+[.][0-9]+$/.test(current) ||
    next.localeCompare(current, 'en', { numeric: true }) <= 0) {
  throw Error(next + ' must be newer than ' + current)
}
NODE
    bash scripts/publish-release.sh "$VERSION" "$GITHUB_REPO"
    exit 0 ;;
  --build) ;;
  *) fail "Unknown mode: $MODE" ;;
esac

# --- Signing pre-check ---
: "${CSC_NAME:?Set CSC_NAME to the Apple Development signing identity}"
case "$CSC_NAME" in
  Apple\ Development:*) ;;
  *) echo "CSC_NAME must be an Apple Development identity (got: $CSC_NAME)" >&2; exit 1 ;;
esac

security find-identity -v -p codesigning \
  | grep -F -- "\"${CSC_NAME}\"" >/dev/null \
  || { echo "Signing identity not found or invalid: ${CSC_NAME}" >&2; exit 1; }

echo ">> Building with forced code signing..."
pnpm build
pnpm clean:release
# Apple's TSA flakes under bulk codesign; wrap codesign with retries for this build only.
CODESIGN_SHIM_DIR="$(mktemp -d "${TMPDIR:-/tmp}/buddy-codesign-shim.XXXXXX")"
cleanup_codesign_shim() { rm -rf "$CODESIGN_SHIM_DIR"; }
trap cleanup_codesign_shim EXIT
install -m 755 scripts/codesign-with-tsa-retry.sh "$CODESIGN_SHIM_DIR/codesign"
CUSTOM_DMGBUILD_PATH="$(sh scripts/prepare-dmgbuild.sh)" \
  PATH="${CODESIGN_SHIM_DIR}:${PATH}" \
  CSC_IDENTITY_AUTO_DISCOVERY=false \
  CSC_NAME="$CSC_NAME" \
  pnpm exec electron-builder --mac --publish never \
    -c.mac.forceCodeSigning=true \
    -c.mac.notarize=false
cleanup_codesign_shim
trap - EXIT
echo "   Build complete ✓"

# Verify signed files before packaging sources.
echo ">> Verifying release signing..."
bash scripts/verify-release-signing.sh "$PACKAGE_VERSION"
echo "   Signing verified ✓"


# Package sources from the exact checked-out release commit.
git archive --format=tar.gz --prefix="buddy-${VERSION}/" HEAD -o "release/buddy-${VERSION}-source.tar.gz"
git archive --format=zip --prefix="buddy-${VERSION}/" HEAD -o "release/buddy-${VERSION}-source.zip"
