<p align="center">
  <img src="assets/logo.png" alt="Gemini-chan Custom" width="96" />
</p>

<h1 align="center">gemini-chan-custom</h1>

> **Unofficial custom fork of [OrangeOrcaDraws/gemini-chan-antigravity-pet](https://github.com/OrangeOrcaDraws/gemini-chan-antigravity-pet) (base `v2.2.0`).**
> Not affiliated with or endorsed by Google or @OrangeOrcaDraws. Original software is MIT-licensed; character artwork remains non-commercial with credit to **@OrangeOrcaDraws**.

**gemini-chan-custom** trims upstream promotional bloat and turns the Gemini-chan Antigravity sidebar into a focused daily engineering cockpit: **Model Quotas** above API estimates, live **Active Agents** monitoring, 13 curated **Skill Prompts**, **Changed Files & Quick Actions**, and a fork-safe updater pointed at this repository so upstream releases never overwrite custom edits.

## Previews

| Dark Mode · Overview, Context Handoff & Quotas | Dark Mode · Active Agents, Skills & Files | Light Mode · Cross-Chat Search |
| :---: | :---: | :---: |
| ![Dark mode overview showing Context 64% handoff warning, Model Quotas with burn-rate ETA, and OpenCode spend](./docs/screenshots/overview-dark.png) | ![Dark mode activity cards showing Active Agents, session health pills, 13 Skill Prompts, and Changed Files with 4 Quick Actions](./docs/screenshots/activity-dark.png) | ![Light mode header cross-chat search dropdown above the Gemini-chan stage](./docs/screenshots/search-light.png) |

*(Previews use sanitized sample data; `docs/screenshots/` is kept out of `scripts/install.mjs` so local plugin installs stay lean.)*

## Custom Additions

- **Model Quotas priority layout, burn-rate & OpenCode spend** — Places **Model Quotas** directly above **API-equivalent value**, adds live burn-rate / time-to-empty estimates (`~1h 15m left`) with a low-pool `oc` nudge (`quota-burn.mjs`), and shows read-only **OpenCode** Gemini/DeepSeek spend (`opencode-usage.mjs`, `Month / 7d` toggle) inside the same card.
- **60% Context handoff bar** — Shows an inline amber (`60%+`) or red (`80%+`) bar inside **Context** with a one-click **Handoff** copy button for `agent-token-saver`.
- **Compact header & Cross-Chat Search** — Removes the duplicate `Actions` button, turns **Settings** into an icon-only `⚙` button, and puts a live local `transcript.jsonl` search bar (`transcript-search.mjs`, `GET /api/search`) right in the header (click any match to copy a recall snippet).
- **Active Agents monitor & session health telemetry** (`sidecars/gemini_chan/companion-activity.mjs`) — Lists spawned subagents, roles, models, and live status plus a compact health strip inside the same card for tool errors, slow commands (`>= 5s`), and hook blocks (`guard-bash`, `guard-secrets`, `stop-check`).
- **Curated Skill Prompts** — Ships 13 one-click copy presets matching `ai-dev-kit` skills (`$plan-feature`, `$work-issue`, `$test-driven-development`, `$debug-error`, `$systematic-debugging`, `$verify`, `$review-changes`, `$multi-eye-review`, `$security-audit`, `$explain-code`, `$teach-mode`, `$project-init`, `$commit-and-pr`).
- **Changed Files & Quick Actions** — Tracks files touched in the current conversation (click any row to copy its path) plus 4 quick buttons: `Diff`, `Verify`, `Explain`, and `Handoff` (5-line session handoff prompt).
- **Fork-safe updater** — Repoints `update-checker.mjs` and `update-installer.mjs` to `NiroulaSunam/gemini-chan-custom` so clicking **Update now** will never overwrite local customizations with upstream releases.
- **Lean repository** — Drops 5 translated READMEs and ~14 MB of promotional GIFs/WebPs from `docs/` while keeping all runtime assets, scripts, desktop pet, and test suites intact.

## Included Base Features

- Native Antigravity plugin (`plugin.json`, 6 lifecycle hooks in `hooks.json`, auxiliary-pane sidecar) plus optional Electron floating desktop pet and dual **Quota / Context (CTX)** rings.
- **Gemini-chan** and **Claude-chan** companions with auto model switching, shared handoff scenes, 37 animations, outfits (`Starlight Pajamas`), desk toys, and optional SFX.
- Zero prompt token overhead: all context, quota, API-equivalent value, and activity tracking stay local on disk.
- Supports headless/ACP hosts (e.g., `agy` CLI, T3 Code) via `scripts/install.mjs` and `scripts/start-desktop.mjs`.

## Installation & Local Development

Requires **Node.js >= 22.12** and a signed-in **Antigravity** desktop app / CLI (`agy usage`).

### Option 1: Live symlink (recommended for developing this fork)

```sh
git clone https://github.com/NiroulaSunam/gemini-chan-custom.git ~/Developer/gemini-chan-custom
rm -rf ~/.gemini/config/plugins/gemini-chan
ln -s ~/Developer/gemini-chan-custom ~/.gemini/config/plugins/gemini-chan
cd ~/.gemini/config/plugins/gemini-chan && node scripts/install.mjs --no-t3-code
```

Restart Antigravity and open **Plugins → Gemini-chan** in the side panel.

### Option 2: Standard copy install

```sh
git clone https://github.com/NiroulaSunam/gemini-chan-custom.git
cd gemini-chan-custom
chmod +x scripts/run-hook.sh
sh scripts/install.sh
```

For the optional Electron floating desktop pet:

```sh
node scripts/setup-desktop.mjs
```

### Syncing upstream fixes

```sh
git remote add upstream https://github.com/OrangeOrcaDraws/gemini-chan-antigravity-pet.git
git fetch upstream --tags
```

Inspect upstream tags and cherry-pick or merge selectively, preserving the custom files below and re-running `npm test`.

## Verification

```sh
npm test
```

## Key Modified & Added Files

| Path | Purpose |
| --- | --- |
| `sidecars/gemini_chan/companion-activity.mjs` | Local transcript parser for Active Agents, Changed Files, and session health telemetry |
| `sidecars/gemini_chan/quota-burn.mjs` | Local quota history, burn-rate / ETA estimation, and low-5h `oc` nudge |
| `sidecars/gemini_chan/opencode-usage.mjs` | Read-only SQLite reader for local OpenCode Gemini/DeepSeek spend (never reads credentials) |
| `sidecars/gemini_chan/transcript-search.mjs` | Cached cross-chat search over local Antigravity transcripts and touched files |
| `tests/companion-features.test.mjs` | Unit tests for burn-rate, OpenCode usage, session health, and transcript search |
| `sidecars/gemini_chan/app.js` | Skill Prompts, Quick Actions (`Diff`/`Verify`/`Explain`/`Handoff`), agents & files UI |
| `sidecars/gemini_chan/index.html` | Model Quotas priority placement + Active Agents, Skill Prompts, Changed Files cards |
| `sidecars/gemini_chan/styles.css` | Styles for custom companion cards, skill tags, quick actions, and file list |
| `sidecars/gemini_chan/main.mjs` | Wires `companion-activity.mjs` into the sidecar state payload |
| `sidecars/gemini_chan/update-checker.mjs` | Repointed to `NiroulaSunam/gemini-chan-custom` |
| `sidecars/gemini_chan/update-installer.mjs` | Repointed to `NiroulaSunam/gemini-chan-custom` |
| `scripts/install.mjs` | Trimmed `packageFiles` after removing non-English READMEs and promo `docs/` |
| `plugin.json` / `sidecars/gemini_chan/sidecar.json` | Custom fork metadata, description, and suggested prompts |

## References & Credits

- **[OrangeOrcaDraws/gemini-chan-antigravity-pet](https://github.com/OrangeOrcaDraws/gemini-chan-antigravity-pet)** by **@OrangeOrcaDraws** — Base plugin architecture, sidecar, desktop pet, hooks, MIT code, and all original Gemini-chan / Claude-chan artwork.
- **ZipZipPipe & the LLM-chan community** — Character concept inspiration (CC BY-NC-SA 4.0).

## License

| Scope | License | Terms |
| --- | --- | --- |
| Base code & upstream software | [MIT License](./LICENSE) | Copyright (c) 2026 OrangeOrcaDraws (original `LICENSE` preserved) |
| Custom additions in this fork | [MIT License](./LICENSE) | Copyright (c) 2026 Sunam Niroula |
| Character artwork in `assets/` | Non-commercial | Excluded from MIT; credit **@OrangeOrcaDraws**. Commercial use requires permission. |
