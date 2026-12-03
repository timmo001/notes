# notes agents

This repo contains the standalone `notes` CLI and MCP server.

## Stack

- Runtime and package manager: Bun.
- Language: TypeScript.
- Effects and services: Effect v4.
- Docs: Blume and docs-kit under `docs/`, deployed with Alchemy (`docs/alchemy.run.ts`) by the Deploy docs workflow.
- Capture: the PWA and Worker under `capture/`, deployed with Alchemy (`capture/alchemy.run.ts`) by the Deploy capture workflow on pushes to `main`. `docs/stacks/github.ts` writes CI's Cloudflare token and the capture vars into the repository's secrets and variables.
- Task runner: mise.

## Rules

- Keep code at the repo root under `src/`.
- Keep CLI definitions and metadata in the Effect `Command` tree in `src/index.ts`; help, completions, and generated docs consume it.
- Regenerate generated docs with `mise run docs:gen` after changing CLI or MCP metadata.
- Do not hand-edit generated docs pages.
- Keep portable Notes skills under `skills/`, with separate `notes-cli` and `notes-mcp` workflows. The docs site publishes `skills/` at `/.well-known/agent-skills/`. Skills for working on this repository stay in `.agents/skills/`. Keep OpenCode commands, guards, and integration-specific skills in dotfiles.
- `opencode-plugin/` is the Notes OpenCode plugin, loaded from this repository. It registers the `notes` Code Mode namespace from `notes agent tools --json` (`src/agent/tools.ts`) and runs each tool with `notes agent call` in the session's directory, so a new tool there needs no plugin change. It has its own `bun.lock`, outside the workspace, because it pins OpenCode's `@opencode/plugin` and Effect versions; `mise run typecheck` installs and checks it.
- Repository notes live under `projects/{owner}/{repo}`. When no repository can be resolved, use the local scope under `projects/local/{project}`; automated captures use `projects/local/captures`.

## Omarchy Plugin

- `omarchy-plugin/` is the source of truth for the Notes Omarchy plugin. Edit it here, not in the published `timmo001/omarchy-notes` checkout, a dotfiles submodule, or the live plugin directory.
- Pushing plugin changes to Notes `main` runs `.github/workflows/publish-omarchy-plugin.yml`, which validates and publishes `omarchy-plugin/` to `timmo001/omarchy-notes`. Do not push to the published repository directly.
- Validate plugin changes with `omarchy plugin validate .` and the QML lint command in `omarchy-plugin/README.md`, run from `omarchy-plugin/`.

## Skill Ownership And Updates

- This repository owns `skills/notes-cli/SKILL.md`, `skills/notes-mcp/SKILL.md` and `.agents/skills/notes-release/SKILL.md`. Follow `notes-release` for versions and releases.
- `timmo001/skills` imports only `notes-cli` as an unchanged snapshot. Edit the source here, not the imported or installed copy. `notes-mcp` remains available from this repository for explicit MCP use.
- Update order: `notes` source -> `skills` import -> skills `main` -> `dot update`.
- After an authorised source commit and push, run `./dist/skill-maintenance import notes-cli --apply` in the skills checkout. Review and validate the imported snapshot and its `imports.json` revision before committing and pushing skills.
- Then run `dot update`, which fetches the latest skills `main` and installs the new snapshot. Each commit or push still requires user authorisation.

## Tooling Drift

- `tooling.yml` records the Herdr release notes was last reviewed against. Upkeep's [`drift` job](https://upkeep.timmo.dev/running#drift) checks for a newer one.
- Review the release notes against the code named in the entry's `review` line, then record the release by setting `reviewed` in `tooling.yml` and pushing.

## Background Dev Servers

- Start the capture PWA dev server with `mise run serve:capture` and the docs dev server with `mise run serve:docs`. Both run through Pitchfork in the background and restart if they exit or stop responding. Do not run `mise run capture:dev`, `mise run docs:dev`, `vite dev`, `blume dev` or `astro dev` in the foreground from an agent.
- Use the `:status`, `:logs`, `:restart` and `:stop` variants of each, such as `mise run serve:docs:logs`, to manage them.
- The daemons are configured in `pitchfork.toml`. Capture serves `http://127.0.0.1:7490/` and docs `http://127.0.0.1:7470/`, or the next free port, and they are always at `https://capture.notes.localhost` and `https://docs.notes.localhost` through the Pitchfork proxy.
- Test through those HTTPS addresses, in the browser, with curl and anywhere else. Never add the proxy's own port, such as `:8443`, even if Pitchfork prints one: that means the 443 redirect is missing (it's lost on reboot), so run `pitchfork proxy doctor`, then `pitchfork proxy setup -y` to restore it. Use the `127.0.0.1` port only when the proxy isn't running.

## Validation

Run these after source changes:

```bash
mise run docs:gen
mise run check ::: build ::: docs:build
```

CI validates `skills/` and `.agents/skills/` with the shared `lint-agent-skills` workflow.
