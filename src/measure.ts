// Miss rate on real code: take labels that are right today, break each one in memory, and
// count how many the checker notices.
import { checkTool, type Severity } from './rules.ts';
import { scan, type ScannedTool } from './scan.ts';
import { isDeleteVerb, words } from './words.ts';

let root = process.argv[2];
if (!root) {
  console.error('usage: node src/measure.ts <metorial checkout>');
  process.exit(2);
}
let { tools } = scan(root);

function plant(title: string, sample: ScannedTool[], broken: Partial<ScannedTool>) {
  let count: Record<Severity | 'missed', number> = { error: 0, warning: 0, review: 0, missed: 0 };
  for (let tool of sample) {
    let found = checkTool(tool.integration, { ...tool, ...broken });
    let level = (['error', 'warning', 'review'] as const).find(s => found.some(f => f.severity === s));
    count[level ?? 'missed']++;
  }
  let failing = count.error + count.warning;
  console.log(`${title}\n  planted ${sample.length}: ${failing} fail the build ` +
    `(${((100 * failing) / sample.length).toFixed(1)}%), ${count.review} review only, ${count.missed} missed`);
}

let labelled = tools.filter(t => t.destructive === true);
plant('Delete tools relabelled destructive: false',
  labelled.filter(t => isDeleteVerb(t.key)), { destructive: false });
plant('Multi-action tools with a delete option relabelled destructive: false',
  labelled.filter(t => !isDeleteVerb(t.key) && t.actions.some(isDeleteVerb)), { destructive: false });
plant('update_* tools relabelled readOnly: true',
  tools.filter(t => words(t.key)[0] === 'update' && t.readOnly !== true),
  { readOnly: true, destructive: false });

let readOnly = tools.filter(t => t.readOnly === true);
let noisy = readOnly.flatMap(t => checkTool(t.integration, t));
console.log(`Tools labelled readOnly today\n  ${readOnly.length} checked: ` +
  `${noisy.filter(f => f.severity !== 'review').length} fail the build, ${noisy.filter(f => f.severity === 'review').length} review only`);
