# tool-label-check

Every Metorial tool can be tagged `readOnly` or `destructive`, and tool filters group tools by
those tags. This checks that each tag matches what the tool's code does, and fails a pull
request that adds a new mismatch.

It reads source only: no install, build, credentials or API calls. All 1,147 integrations
take about 20 seconds.

## Results on `metorial/metorial` at `f543098` (16 Dec 2026)

20,648 tools checked.

| Finding | Tools | Example |
|---|---|---|
| Delete option, not labelled destructive | 625 in 198 integrations | `snowflake/manage_database` can delete a database and has `destructive: false` |
| Plain delete tool, not labelled destructive | 7 | `recruitee/delete_offer`; its sibling `delete_candidate` is labelled |
| No label at all | 1,767 in 249 integrations | `digital-ocean/create_database` |
| Labelled `readOnly` but clearly writes | 0 | |

The rows overlap: 292 of the 1,767 unlabelled tools also appear in the first two rows.

Plain deletes are in good shape: 1,411 of 1,421 are labelled destructive. Multi-action tools are
where it varies. Of those with a delete option that the checker could trace, 662 are labelled
destructive and 631 are not.

**Open question:** is `destructive` meant to cover a tool that only deletes through one of its
options? If not, the 625 are intended, and the rule should be switched off.

## Use it

Needs Node 22.18 or later.

```sh
npm ci
git clone --depth 1 https://github.com/metorial/metorial ../metorial-src

npm run check -- --root ../metorial-src --only snowflake,recruitee
npm run check -- --root ../metorial-src --write-baseline baseline.json   # accept today's findings
npm run check -- --root ../metorial-src --baseline baseline.json         # fail only on new ones
```

`ci/check-tool-labels.yml` runs the last command on every pull request.
`patches/fix-delete-labels.patch` fixes the 7 plain delete tools.

## How it decides

It follows each tool's handler through the integration's own functions and client methods to the
request that gets sent, and prints that path as evidence.

| Level | Meaning | Fails the build |
|---|---|---|
| error | The tool's name and its code agree that the label is wrong | yes |
| warning | No label, or an undeclared delete option | yes |
| review | One signal only, or a judgement call such as removing a tag | no |

## Accuracy

- **Planted mistakes** (`node src/measure.ts <checkout>`): correct labels on real tools, broken in memory.

  | Planted mistake | Tools | Fails the build | Review only | Missed |
  |---|---|---|---|---|
  | Delete tool marked not destructive | 1,411 | 91.2% | 124 | 0 |
  | Delete option marked not destructive | 754 | 86.3% | 24 | 79 |
  | `update_*` tool marked read-only | 1,318 | 80.3% | 195 | 65 |

- **False alarms:** 50 findings were compared with the source (all 7 errors, 25 random delete
  options, 18 random missing labels). All 50 were factually right. Two deletes are arguably minor:
  closing a browser session and dropping a saved search.
- **Tools labelled `readOnly`:** none of the 11,136 fail the build; 22 are listed for review.

## Limits

- 33 tool definitions in 18 integrations are built by shared helpers and are not checked. The run
  prints the count, and `--json` lists them.
- Where one function handles every tool in an integration, its requests only support what a tool's
  name already says.
- How the platform treats a missing label is not visible in the public code, so this makes no
  claim about impact.
