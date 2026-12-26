# Release Guide

Buddy has two deliberately separate macOS build paths: local adhoc builds and official internal GitHub Releases. Never upload artifacts from the local path.

## Local adhoc builds

Use this path only for local testing:

```bash
pnpm install --frozen-lockfile
pnpm dist
pnpm verify:dist
```

`pnpm dist` disables signing identity auto-discovery. electron-builder may apply an adhoc signature on ARM64 and may skip signing on x64. These artifacts are not compatible with the Apple Development signature chain used by automatic updates and must never be uploaded to GitHub Releases.

For an unpacked local App, use `pnpm package:dir`. The same local-only restriction applies.

## Official GitHub Actions release

Official releases require Apple Development signing with Team ID `XLDSS978CT`, bundle ID `com.buddy.app` and the existing signing authority. This channel intentionally does not use Apple notarization.

The protected GitHub `release` environment holds `MACOS_CERT_P12_BASE64`, `MACOS_CERT_PASSWORD` and `MACOS_SIGN_IDENTITY`. The runner imports them into a temporary keychain, signs both architectures, verifies the artifacts and removes signing material before publishing. Never store or print the certificate or password in source or logs.

Prepare the matching package version and changelog on main, commit and push, then create and push a new immutable version tag:

```bash
git tag vX.Y.Z
git push origin main
git push origin vX.Y.Z
```

The [Release macOS workflow](../.github/workflows/release.yml) performs official publication automatically. A manual `publish=false` dispatch verifies a build without creating a release; only a trusted, explicitly allowed main ref can be used for a branch trial. The normal signing environment is restricted to protected release tags. Failed unpublished tags can be rerun using Actions or dispatched at the exact tag with `publish=true`. Never overwrite a public release or move an existing tag.

Local `pnpm release:signed` remains a signed build/verification tool, not a publication entry point. Do not publish via local `pnpm dist`, `gh release create` or manual asset uploads.

## Release notes (required)

GitHub Release notes must be the matching Keep a Changelog section from `CHANGELOG.md`, not a placeholder like `Release vX.Y.Z`.

Required format (same as historical releases such as v1.3.1):

```markdown
## [X.Y.Z] - YYYY-MM-DD

### Added
- …

### Fixed
- …
```

Rules:

- Before publishing, `CHANGELOG.md` must already contain the `## [X.Y.Z] - YYYY-MM-DD` entry for this version.
- `scripts/publish-release.sh` extracts that section and passes it via `--notes-file` when creating or updating the Draft release.
- Missing or empty changelog entries, or placeholder-only notes (`Release vX.Y.Z`), are release blockers.
- Sections use `### Added` / `### Changed` / `### Fixed` / `### Removed` (omit empty ones), in Chinese, user-facing language.

Do not hand-write `gh release create --notes "Release …"`. The publisher owns notes from `CHANGELOG.md`.

## Enforced publication flow

The official script performs the following fail-closed sequence:

1. Require the explicit Apple Development identity.
2. Build ARM64 and x64 with forced code signing and no notarization.
3. Verify local App bundles, ZIP contents, DMG contents, version fields, Team ID, bundle ID, exact signing authority, and `latest-mac.yml` hashes and sizes.
4. Verify the checkout matches the immutable version tag on main; archive that exact commit without changing history.
5. Create the GitHub Release as Draft (or retry an existing unpublished Draft), setting notes from the matching `CHANGELOG.md` section.
6. Upload DMG, ZIP, and source archives; upload `latest-mac.yml` last.
7. Download the seven official assets from GitHub by tag, compare with local artifacts and repeat the complete packaged-artifact verification.
8. Publish and mark Latest only after remote verification passes.
9. Verify that GitHub `releases/latest` points to the target tag and its `latest-mac.yml` matches the verified metadata.

If post-publication feed validation fails, the script returns the Release to Draft.

## Release blockers

Stop the release when any command reports:

- `Signature=adhoc`;
- `TeamIdentifier=not set` or a Team ID other than `XLDSS978CT`;
- `skipped macOS application code signing`;
- a signing authority different from the selected `CSC_NAME`;
- a missing GitHub asset;
- a ZIP/DMG/version/hash/metadata mismatch;
- failed remote download or verification;
- missing `CHANGELOG.md` entry for the version, or placeholder release notes such as `Release vX.Y.Z`.

A Release page containing correctly named files is not completion evidence. Reviewer approval requires the remote download verifier to pass. Release notes must match the Keep a Changelog section for that version.

## Read-only verification of an existing Release

To audit a published tag without changing it:

```bash
CSC_NAME='Apple Development: coolbor@gmail.com (LL5Q233Q8L)' \
  scripts/verify-published-release.sh vX.Y.Z davidhoo/buddy
```

The command downloads assets into a temporary directory, verifies them, and removes the temporary files. It does not edit the GitHub Release or the installed App.

## Recovery

When upload or remote verification fails, the Release remains Draft. Correct the build, credentials, network, or assets and rerun the failed GitHub Actions workflow for that tag. Do not publish the Draft manually and do not bypass verification.
