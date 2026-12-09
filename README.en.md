# helios-dsh

[中文 README](readme.md)

Helios-style multi-agent software delivery for DeepSeek Harness (DSH). Choose the **Helios delivery chain** mode when creating a task; the main agent acts as a read-only dispatcher, starts the workflow, and shows progress, artifacts, human gates, and the final change set in a conversation card.

## Highlights

- **Helios delivery chain** mode (Agent preset) for new tasks; optional auto-dispatch can be enabled in settings.
- Explicit `/helios run` for automation and manual control.
- Three delivery modes (`fast`, `standard`, `strict`) for the built-in workflow; explicit Profile stage settings win over mode defaults.
- Preflight shows whether the frozen workflow includes testing and final human approval. The delivery summary reports what actually ran.
- Human approval gates, acceptance criteria, code/review/test evidence, and rework loops.
- Isolated delivery branches with a local commit after successful development. Inspect the diff between the baseline and delivery commit, then apply it by fast-forwarding the source branch. Older runs retain patch-based integration.
- Cross-session run center, localized run card, and settings page under **Settings → Helios delivery chain**.
- Durable SQLite state plus compact session-card replay.

## Install

```bash
dsh plugin --profile web add helios-dsh
dsh web --no-open --port 3081
```

From a source checkout:

```bash
git clone https://github.com/SolomonFang/helios-dsh.git
cd helios-dsh
pnpm install
pnpm build
dsh plugin --profile web add "$PWD"
```

## Configuration

Copy [`helios.example.yml`](helios.example.yml) to `<project>/.helios.yml` or `$DSH_HOME/helios.yml`. Project values override global values; `repositoryRoots` are additive.

The five built-in agents use the `helios-requirements`, `helios-design`, `helios-development`, `helios-review`, and `helios-testing` presets. The development preset has file-write and shell tools; requirements, design, and review are read-only.

With Worktree isolation enabled, you can require isolation in Settings. If a target is dirty or lacks a Git baseline, Helios pauses. Clean the repository and run `/helios resume --run <id>` to retry, or explicitly allow in-place work on the listed paths with `/helios resume --run <id> --allow-original <confirmation-id>` from the pause notice. Each confirmation ID is valid only for that pause.

## Security boundary

Worktrees isolate working-tree files, **not** the whole machine. Child agents still receive the original repository path and may write to it through absolute paths; the plugin detects a dirty source repository but does not roll those writes back. Use the Host's filesystem/shell sandbox and approval policy for strong isolation. `helios_git_diff` omits common environment, credential, key, and secret files.

## Development

```bash
pnpm typecheck
pnpm build
pnpm test
pnpm market:check
```

See the [Chinese README](readme.md) for the complete workflow, commands, configuration reference, and troubleshooting.
