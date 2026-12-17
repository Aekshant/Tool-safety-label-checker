import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { scan } from '../src/scan.ts';

let dirs: string[] = [];
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })));

const CLIENT = `
import axios from 'axios';
export class Client {
  private http = axios.create({ baseURL: 'https://api.example.com' });
  async getJob(id: string) { return (await this.http.get(\`/jobs/\${id}\`)).data; }
  async updateJob(id: string, data: object) { return (await this.http.put(\`/jobs/\${id}\`, data)).data; }
  async deleteJob(id: string) { await this.http.delete(\`/jobs/\${id}\`); }
  async removeTag(id: string) { await this.http.delete(\`/jobs/\${id}/tags\`); }
  async searchJobs(q: string) { return (await this.http.post('/jobs/search', { q })).data; }
}`;

function makeRepo(files: Record<string, string>): string {
  let root = mkdtempSync(path.join(tmpdir(), 'label-check-'));
  dirs.push(root);
  let all = { 'package.json': '{}', 'src/lib/client.ts': CLIENT, ...files };
  for (let [file, text] of Object.entries(all)) {
    let full = path.join(root, 'integrations/demo', file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

function tool(key: string, tags: string, body: string, input = 'z.object({ id: z.string() })') {
  return `
import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';
export let t = SlateTool.create(spec, { name: 'T', key: '${key}', ${tags} })
  .input(${input})
  .output(z.object({}))
  .handleInvocation(async ctx => { let client = new Client(); ${body}; return { output: {}, message: '' }; })
  .build();`;
}

function check(source: string, extra: Record<string, string> = {}) {
  return scan(makeRepo({ 'src/tools/t.ts': source, ...extra })).findings.map(
    f => `${f.severity}:${f.rule}`
  );
}

// 1. Planted mistakes must be caught.
test('delete tool without a destructive label', () => {
  assert.deepEqual(check(tool('delete_job', 'tags: { readOnly: false }', 'await client.deleteJob(ctx.input.id)')),
    ['error:delete-not-destructive']);
});
test('delete tool with no tags gives one finding, not two', () => {
  assert.deepEqual(check(tool('delete_job', '', 'await client.deleteJob(ctx.input.id)')),
    ['error:delete-not-destructive']);
});
test('update tool labelled readOnly', () => {
  assert.deepEqual(check(tool('update_job', 'tags: { readOnly: true }', 'await client.updateJob(ctx.input.id, {})')),
    ['error:readonly-but-writes']);
});
test('both labels true', () => {
  assert.ok(check(tool('get_job', 'tags: { readOnly: true, destructive: true }', 'await client.getJob(ctx.input.id)'))
    .includes('error:contradictory-labels'));
});
test('missing label', () => {
  assert.deepEqual(check(tool('update_job', '', 'await client.updateJob(ctx.input.id, {})')), ['warning:missing-label']);
});
for (let [name, field] of [
  ['enum', `action: z.enum(['update', 'delete'])`],
  ['enum split over lines', `action: z\n  .enum(['update', 'delete'])`],
  ['boolean flag', `delete: z.boolean().optional()`]
] as const) {
  test(`delete option as ${name}`, () => {
    assert.deepEqual(
      check(tool('manage_job', 'tags: { destructive: false }',
        'await client.deleteJob(ctx.input.id)', `z.object({ id: z.string(), ${field} })`)),
      ['warning:action-can-delete']);
  });
}
test('label hidden behind an imported constant', () => {
  let source = tool('delete_job', 'tags: writeTags', 'await client.deleteJob(ctx.input.id)')
    .replace("import { spec }", "import { writeTags } from '../lib/tags';\nimport { spec }");
  assert.deepEqual(check(source, { 'src/lib/tags.ts': 'export const writeTags = { readOnly: false } as const;' }),
    ['error:delete-not-destructive']);
});
test('client made by a factory that returns functions', () => {
  let source = tool('delete_job', 'tags: { readOnly: false }', 'await api.deleteJob(ctx.input.id)')
    .replace('let client = new Client()', 'let api = makeApi()')
    .replace("import { Client } from '../lib/client'", "import { makeApi } from '../lib/api'");
  let api = `import { http } from './http';
    export let makeApi = () => { return { deleteJob: async (id: string) => http.request({ method: 'DELETE', url: '/jobs/' + id }) }; };`;
  assert.deepEqual(check(source, { 'src/lib/api.ts': api }), ['error:delete-not-destructive']);
});

test('a relative root gives the same findings as an absolute one', () => {
  let source = tool('delete_job', 'tags: writeTags', 'await client.deleteJob(ctx.input.id)')
    .replace("import { spec }", "import { writeTags } from '../lib/tags';\nimport { spec }");
  let root = makeRepo({
    'src/tools/t.ts': source,
    'src/lib/tags.ts': 'export const writeTags = { readOnly: false };'
  });
  let absolute = scan(root).findings;
  assert.equal(absolute[0]?.rule, 'delete-not-destructive');
  assert.deepEqual(scan(path.relative(process.cwd(), root)).findings, absolute);
});

// 2. Correct labels must stay quiet.
test('correct labels produce nothing', () => {
  assert.deepEqual(check(tool('delete_job', 'tags: { destructive: true }', 'await client.deleteJob(ctx.input.id)')), []);
  assert.deepEqual(check(tool('get_job', 'tags: { readOnly: true }', 'await client.getJob(ctx.input.id)')), []);
  assert.deepEqual(check(tool('update_job', 'tags: { destructive: false }', 'await client.updateJob(ctx.input.id, {})')), []);
});
test('search over POST is still a read', () => {
  assert.deepEqual(check(tool('search_jobs', 'tags: { readOnly: true }', 'await client.searchJobs(ctx.input.id)')), []);
});
test('names that only sound like deletes', () => {
  assert.deepEqual(check(tool('remove_background', 'tags: { readOnly: false }', 'await client.searchJobs(ctx.input.id)')), []);
  assert.deepEqual(check(tool('list_deleted_jobs', 'tags: { readOnly: true }', 'await client.searchJobs(ctx.input.id)')), []);
});
test('Map.delete is not a request', () => {
  assert.deepEqual(check(tool('get_job', 'tags: { readOnly: true }', 'let m = new Map(); m.delete(ctx.input.id); await client.getJob(ctx.input.id)')), []);
});
test('an event name containing "delete" is data, not an action', () => {
  assert.deepEqual(check(tool('create_webhook', 'tags: { readOnly: false }', 'await client.searchJobs(ctx.input.id)',
    `z.object({ event: z.enum(['job.create', 'job.delete']) })`)), []);
});
test('a shared dispatcher does not make every tool a delete', () => {
  let source = tool('get_job', 'tags: { readOnly: true }', "await invoke('get_job', ctx)")
    .replace("import { spec }", "import { invoke } from '../lib/invoke';\nimport { spec }");
  let invoke = `import { Client } from './client';
    export async function invoke(key: string, ctx: any) {
      let client = new Client();
      if (key === 'delete_job') return client.deleteJob(ctx.input.id);
      return client.getJob(ctx.input.id);
    }`;
  assert.deepEqual(check(source, { 'src/lib/invoke.ts': invoke }), []);
});
test('removing a tag is left for a person to judge', () => {
  assert.deepEqual(check(tool('remove_tag', 'tags: { readOnly: false }', 'await client.removeTag(ctx.input.id)')),
    ['review:sends-delete-request']);
});

// 3. The gate: old findings are tolerated, new ones fail.
test('baseline lets known findings pass and fails on new ones', () => {
  let bad = tool('delete_job', '', 'await client.deleteJob(ctx.input.id)');
  let root = makeRepo({ 'src/tools/t.ts': bad });
  let cli = path.join(import.meta.dirname, '../src/cli.ts');
  let baseline = path.join(root, 'baseline.json');
  let run = (...args: string[]) => spawnSync(process.execPath, [cli, '--root', root, ...args], { encoding: 'utf8' });

  assert.equal(run().status, 1);
  assert.equal(run('--write-baseline', baseline).status, 0);
  assert.equal(run('--baseline', baseline).status, 0);

  writeFileSync(path.join(root, 'integrations/demo/src/tools/new.ts'), bad.replace('delete_job', 'delete_all_jobs'));
  let result = run('--baseline', baseline);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /demo\/delete_all_jobs/);
  assert.doesNotMatch(result.stdout, /demo\/delete_job /);
  assert.equal(run('--only', 'nope').status, 2);
});
