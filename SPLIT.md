# jankurai

Status: initial split-family extraction
Owner: Jankurai maintainers
Last reviewed: 2026-06-12
Applies to: jankurai

## Role

Public hub, installer, GitHub Action, family manifest, lock, and local fusion.

## Repositories

- Historical Jeryu repo: `root/jankurai`
- Primary GitHub repository: `neverhuman/jankurai`
- Release tag pattern: `v1.7.5`
- Source extraction commit: `cea83b0cbe204be276a2f0299cd760f6812ea2b0`

## Split Rules

- GitHub is authoritative; Jeryu refs are retained as historical inputs.
- Release builds depend on immutable GitHub tags, not branches.
- Local development uses the hub `scripts/fuse.sh` output under `.fusion/`.
- Committed manifests must not depend on sibling checkout paths.
- Generated outputs are regenerated from their source contracts or build commands.

## Family Auditor Pin

`agent/auditor-pin.toml` in this hub is the one auditor version the whole family
runs. `scripts/validate-family.mjs` fails, naming every repository that
disagrees, when a member checkout declares a different `auditor_version` in
`agent/standard-version.toml` or a different `release-tag` default in its
`action.yml`. Members are only checked when their checkout is present, so run
`bash scripts/validate-family.sh --checkouts` for the whole family.
Before a release is tagged, add `--pins-on-main`: every `family.lock` pin must
then also be reachable from its member's `origin/main` in that checkout (fetch
it first), so a pin to an unmerged branch tip fails even when its `ci-<sha>` tag
exists. The required lane runs both on a fresh composition:
`bash scripts/locked-family.sh` fetches every member into reused bare object stores
under the lane’s `target/locked-family`. It reads the committed hub and member
trees directly, applies the same metadata, dependency, auditor-pin and vendored
trust validators, checks each real immutable tag, and proves main ancestry.
It creates no extra working copies. Stores under `target/locked-family/objects`
are keyed by member and remote URL; repeated runs reuse blobs and immutable
snapshot refs rather than copying full history. Each fetch uses private refs and
checks that observation's actual tag object, peeled commit and main ancestry.
Per-run `run-*` directories retain small success or failure receipts. Failed
fetch refs and historical snapshots retain custody of unique commits; automatic
GC is disabled during fetch. Growth is proportional to new remote objects and
small run receipts, not fourteen full histories per invocation.

No legacy evidence, snapshots or diagnostic receipts are automatically deleted.
Before manual cleanup, follow host custody rules: inspect status, stashes,
local-only commits and remote tags, inspect receipts, and bundle and verify any
unique commits before removing their only store. Interrupted initialization may
leave an empty `.init-*` store; inspect it by the same rules before cleanup.
The hub also accepts registered Git worktrees under its own `.agent/worktrees/`;
foreign gitfiles and symlinked checkout paths are refused.

One narrow allowance: while the pinned release is being cut and is not yet
published, the pin may name `previous_published_release_tag`, the release
immediately before the pin in the hub `CHANGELOG.md`. An `action.yml`
`release-tag` default may then be that tag, so consumers who take the default
can still install a published release. No other default is accepted, and
`auditor_version` is never relaxed. The allowance ends by itself: it is refused
once `binary_sha256` is no longer `"pending"`, and it needs
`previous_published_release_expires` (a date), after which `validate-family`
fails until both fields are removed. Remove them once the pinned release is
published and the Action defaults have moved to it.

Moving the pin is a release decision, and it does not change any live score by
itself: a person still has to re-cut and re-install the governed scorer the
forge runs (`jeryu/jankurai`), then record its `binary_sha256` in the pin file.
Until that measurement exists the field stays `pending`.

## Family Gate Contract

`contracts/gate-contract.md` defines the one lane surface every member owns:
`bash scripts/ci-local.sh <lane>` dispatching to `ops/ci/<lane>.sh` for
`required`, `fast`, `security`, `audit` and `gates` (with `all` as an alias of
`gates`), defaulting to `required`, exiting 2 on an unknown lane, and a
`required` lane that compiles the member and runs its tests offline without
downloading anything.

`bash scripts/validate-family.sh --gate-contract` parses each present member's
`scripts/ci-local.sh` and `ops/ci/required.sh` and reports every violation. It
is advisory: the report does not fail the run. `--gate-contract-blocking` makes
it fail, and neither check runs in a plain `validate-family` invocation while
the family's lane surfaces converge.

## Required Local Check

```bash
bash scripts/ci-local.sh required
```
