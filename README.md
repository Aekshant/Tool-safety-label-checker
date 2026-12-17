# tool-label-check

Finds Metorial tools whose `readOnly` / `destructive` labels don't match what their code does, and
stops new mismatches in pull requests.

```text
warning snowflake/manage_database  action-can-delete
        "delete" option deletes (DELETE /api/v2/databases/${encodeURIComponent(name)}) but has destructive: false
        integrations/snowflake/src/tools/manage-database.ts:6
        evidence: integrations/snowflake/src/lib/client.ts:257 via SnowflakeClient.deleteDatabase
```

**Why it matters:** Metorial's tool filters group tools as read-only, write or destructive, and the
docs call this "concrete access control". The filter is only as good as the labels.

It only reads source code. It needs no build, credentials or API calls, and scans all 1,147
integrations in about 20 seconds.

## What it found

In `metorial/metorial` at commit `f543098` (16 Dec 2026), out of 20,648 tools:

| Finding | Tools | Example |
|---|---|---|
| Has a delete option, not labelled destructive | **625** in 198 integrations | `snowflake/manage_database`, `stripe/manage_customers` |
| Plain delete tool, not labelled destructive | **7** | `recruitee/delete_offer` (its sibling `delete_candidate` is labelled) |
| No label at all | **1,767** in 249 integrations | `digital-ocean/create_database` |
| Labelled `readOnly` but clearly writes | **0** | |

292 of the unlabelled tools are also counted in the first two rows.

Plain delete tools are in good shape: 1,411 of 1,421 are labelled destructive. The inconsistency is
in tools with several actions. Where the checker could trace the delete, 662 are labelled
destructive and 631 are not.

> **Open question for Metorial:** should `destructive` cover a tool that deletes through only one
> of its options? If not, the 625 are intended and the `action-can-delete` rule should be removed.

## Quick start

Needs Node 22.18 or later. Run this from the project folder:

```sh
npm ci

# Get the exact version scanned above
git init ../metorial-src
git -C ../metorial-src fetch --depth 1 https://github.com/metorial/metorial f543098407823450e2b4dfb503bd3271524a5e92
git -C ../metorial-src checkout FETCH_HEAD

# Check one integration
npm run check -- --root ../metorial-src --only snowflake
```

| Option | What it does |
|---|---|
| `--root <dir>` | The Metorial checkout to scan (required) |
| `--only <a,b>` | Scan only these integrations |
| `--review` | Also print the "review" findings |
| `--json <file>` | Save every finding, plus the definitions that couldn't be checked |
| `--write-baseline <file>` | Record today's errors and warnings as known |
| `--baseline <file>` | Report only what isn't in that file |

Exit codes: `0` nothing new, `1` new errors or warnings, `2` could not run.

## Use it on pull requests

Nobody has to fix 2,107 findings first. Record them once, then fail only on new ones:

```sh
npm run check -- --root ../metorial-src --write-baseline baseline.json
npm run check -- --root ../metorial-src --baseline baseline.json
```

With the baseline in place, removing `destructive: true` from `recruitee/delete_candidate` fails
the check on that one tool:

```text
error   recruitee/delete_candidate  delete-not-destructive
        ...
1 new, 2107 already in the baseline.
```

[`ci/check-tool-labels.yml`](ci/check-tool-labels.yml) is a GitHub Actions workflow for this. It has
not been run on GitHub yet.

## How it works

```text
delete_offer handler  ->  RecruiteeClient.deleteOffer  ->  request('delete', '/offers/...')
                                                                  |
                         label: { readOnly: false }   <- compare ->   deletes data
```

1. **Find** every `SlateTool.create(...)` call and read its labels, including labels kept in shared constants.
2. **Trace** the handler through the integration's own functions and client methods to each request
   it can send: REST calls, GraphQL mutations and AWS SDK delete commands.
3. **Compare** the requests and the tool's name with its labels, and print the path as evidence.

| Rule | Level | Reported when |
|---|---|---|
| `delete-not-destructive` | error | A tool named as a delete sends a delete and isn't labelled destructive |
| `readonly-but-writes` | error | A tool named as a write is labelled `readOnly` and sends PUT, PATCH or DELETE |
| `contradictory-labels` | error | Both labels are `true` |
| `action-can-delete` | warning | A delete option reaches a delete and isn't labelled destructive |
| `missing-label` | warning | Neither label is set |
| `sends-delete-request` | review | A delete request is sent, but nothing in the name or options says so |

Errors and warnings fail the check. Review items never do. The first two rules drop to review when
the evidence is weaker, for example a `readOnly` tool that creates embeddings with a POST.

## How accurate it is

**Does it catch mistakes?** Correct labels on real tools were broken in memory, then checked again:

| Planted mistake | Tools | Fails the check | Review only | Missed |
|---|---|---|---|---|
| Delete tool marked not destructive | 1,411 | 1,287 (91.2%) | 124 | 0 |
| Delete option marked not destructive | 754 | 651 (86.3%) | 24 | 79 |
| `update_*` tool marked read-only | 1,318 | 1,058 (80.3%) | 195 | 65 |

Reproduce it with `node src/measure.ts ../metorial-src`.

**Does it raise false alarms?** 50 findings were compared with the source: all 7 errors, plus 25
delete options and 18 missing labels picked at random. All 50 were factually right, though two
deletes are arguably minor (closing a browser session and dropping an async search). Of the 11,136
tools labelled `readOnly` today, none fail the check and 22 are listed for review.

## Limits

- **Some tools aren't checked.** 33 definitions in 18 integrations are built by shared helpers. Each
  run prints the count, and `--json` lists them.
- **Shared dispatchers are treated cautiously.** If one function handles every tool in an
  integration, its requests only back up what a tool's name or options already say.
- **Some deletes are hard to see.** APIs that delete through a generic POST can be missed or land in review.
- **It makes no claim about impact.** The public code doesn't show how the platform treats a missing label.

## Suggested fix

[`patches/fix-delete-labels.patch`](patches/fix-delete-labels.patch) adds `destructive: true` to the
7 plain delete tools in Bouncer, Firecrawl, Oracle Fusion Cloud and Recruitee. It applies cleanly to
`f543098`, but Metorial's own build and tests have not been run against it.

```sh
git -C ../metorial-src apply "$PWD/patches/fix-delete-labels.patch"
```

## Development

```sh
npm test            # 19 tests: planted mistakes, correct labels, baseline behaviour
npm run typecheck
```

| File | Role |
|---|---|
| `src/project.ts` | Parses an integration and resolves names across its files |
| `src/tools.ts` | Finds tools and reads their labels and options |
| `src/trace.ts` | Follows a handler to the requests it can send |
| `src/rules.ts` | Turns labels and requests into findings |
| `src/words.ts` | Decides which names mean delete, write or read |
| `src/scan.ts`, `src/cli.ts` | Scan the repo and provide the command line |
| `src/measure.ts` | Runs the planted-mistake measurement |
