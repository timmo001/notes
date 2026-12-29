---
name: notes-release
description: Version and release the notes CLI and its library, @timmo001/effect-notes. Use when bumping versions, preparing or publishing a GitHub release, or debugging the Package stable release workflow.
license: Apache-2.0
compatibility: Requires mise, Bun and the GitHub CLI from the notes repository root.
---

# Releasing notes

One semver version covers the CLI and `@timmo001/effect-notes`. Publishing a non-prerelease GitHub release runs `.github/workflows/release.yml`. It builds the Linux archives, deb and RPM packages, publishes `@timmo001/effect-notes` to npm and JSR through OIDC with no tokens, builds `repo-notes-bin` for the `timmo` pacman repository, attaches it to the release and updates it in the AUR. Prereleases publish nothing. `repo-notes-git` follows `main` on its own, versioned from the latest tag.

## Bump the version

The npm and JSR jobs fail unless the release tag matches every manifest exactly, with no `v` prefix. Set the same version in:

- `package.json` (the CLI's `--version` and the MCP server read it)
- `packages/effect-notes/package.json` and `packages/effect-notes/jsr.json`
- `pkgver` in `.scripts/linux/PKGBUILD.bin` (the release rewrites it, but keep it current)

Run `bun install` to refresh `bun.lock`, then run the checks from `AGENTS.md` before committing.

Keep the epochs in the PKGBUILDs under `.scripts/linux/`: `epoch=1` for the binary packages and `epoch=2` for `repo-notes-git`. Releases used `YYYYMMDD.N` tags before 1.0.0, and without the epoch pacman sees semver as a downgrade. The git package needs 2 because one build already shipped as `1:20261010.0.r107`.

Pick the next version from the latest release: a breaking change raises the major, a feature the minor, a fix the patch. A breaking release, one that makes people change their setup, is agreed with the maintainer first.

## Release notes

Write the notes with the `groundwork-release-notes` skill, from `git log <previous version>..<release commit>`, and save the draft to `notes.md` before running `gh release create`. For notes:

- Anything that breaks scripts, agents or existing notes, such as a renamed command, flag, `--json` field, MCP tool or input, library export, or a change to where or how notes are stored, goes under `### Breaking` with how to update them.
- In `### Other changes`, group only what the sections above don't already explain by part: `**CLI**:`, `**TUI**:`, `**MCP server**:`, `**OpenCode plugin**:`, `**Library**:` (`@timmo001/effect-notes`) and `**Docs**:`. Leave out a part with nothing left to say.
- Link new features to their page on [notes.timmo.dev](https://notes.timmo.dev).

## Publish

Create the release with `gh release create <version> --notes-file notes.md`. The workflow's `release-version` dispatch input reruns only the Linux packages, since the npm and JSR jobs need a release event.

## Registries

Both registries are already set up: the npm package trusts `release.yml` and the JSR package is linked to this repository. A new package under `packages/` needs the same before its first release, which is the `npm-jsr-first-publish` skill's job.
