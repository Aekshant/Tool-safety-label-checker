#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Finding } from './rules.ts';
import { scan, type Scan } from './scan.ts';

const HELP = `
tool-label-check: compares each tool's readOnly/destructive tags with what its code does

  node src/cli.ts --root <metorial checkout> [options]

  --only <a,b>              check these integrations only
  --baseline <file>         ignore findings already recorded in this file
  --write-baseline <file>   record today's errors and warnings, then exit 0
  --json <file>             write every finding, including review items
  --review                  also print review items (they never fail the run)

Exit code: 0 = nothing new, 1 = new errors or warnings, 2 = could not run.
`.trim();

function main(): number {
  let { values } = parseArgs({
    options: {
      root: { type: 'string' },
      only: { type: 'string' },
      baseline: { type: 'string' },
      'write-baseline': { type: 'string' },
      json: { type: 'string' },
      review: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false }
    }
  });
  if (values.help || !values.root) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }

  let result = scan(values.root, values.only?.split(',').filter(Boolean));
  if (values.json) {
    writeFileSync(values.json, `${JSON.stringify({ findings: result.findings, unchecked: result.unchecked }, null, 2)}\n`);
  }

  let failing = result.findings.filter(f => f.severity !== 'review');
  if (values['write-baseline']) {
    let ids = [...new Set(failing.map(fingerprint))].sort();
    writeFileSync(values['write-baseline'], `${JSON.stringify(ids, null, 2)}\n`);
    console.log(`Recorded ${ids.length} known findings in ${values['write-baseline']}`);
    return 0;
  }

  let known = new Set<string>(
    values.baseline ? JSON.parse(readFileSync(values.baseline, 'utf8')) : []
  );
  let fresh = failing.filter(f => !known.has(fingerprint(f)));
  print([...fresh, ...(values.review ? result.findings.filter(f => f.severity === 'review') : [])]);
  summarise(result, fresh.length, failing.length - fresh.length);
  return fresh.length > 0 ? 1 : 0;
}

/** Leaves out line numbers so that unrelated edits do not resurface old findings. */
function fingerprint(f: Finding): string {
  return `${f.integration}/${f.key}:${f.rule}`;
}

function print(findings: Finding[]) {
  for (let f of findings) {
    console.log(`${f.severity.padEnd(7)} ${f.integration}/${f.key}  ${f.rule}`);
    console.log(`        ${f.message}`);
    console.log(`        ${f.file}:${f.line}`);
    if (f.evidence) {
      let via = f.evidence.chain.length ? ` via ${f.evidence.chain.join(' > ')}` : '';
      console.log(`        evidence: ${f.evidence.file}:${f.evidence.line}${via}`);
    }
    console.log();
  }
}

function summarise(result: Scan, fresh: number, known: number) {
  let count = (s: Finding['severity']) => result.findings.filter(f => f.severity === s).length;
  console.log(
    `${result.tools.length} tools in ${result.integrations} integrations: ` +
      `${count('error')} errors, ${count('warning')} warnings, ${count('review')} to review.`
  );
  console.log(`${fresh} new, ${known} already in the baseline.`);
  if (result.unchecked.length) {
    console.log(`${result.unchecked.length} helper-built tool definitions were NOT checked (see --json).`);
  }
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
