import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Project } from './project.ts';
import { checkTool, type Finding } from './rules.ts';
import { findTools, type Tool, type Unchecked } from './tools.ts';

export type ScannedTool = Tool & { integration: string };
export type Scan = {
  integrations: number;
  tools: ScannedTool[];
  findings: Finding[];
  unchecked: (Unchecked & { integration: string })[];
};

/** Metorial keeps these in the repo but never publishes them. */
const EXCLUDED = /^super-booble-/;

export function scan(root: string, only?: string[]): Scan {
  // Imports resolve to absolute paths, so the files we index must be absolute too.
  let base = path.resolve(root, 'integrations');
  if (!existsSync(base)) throw new Error(`No integrations/ folder in ${root}`);
  for (let name of only ?? []) {
    if (!existsSync(path.join(base, name))) throw new Error(`No integration called "${name}"`);
  }
  let names = (only ?? readdirSync(base)).filter(n => !EXCLUDED.test(n)).sort();

  let result: Scan = { integrations: 0, tools: [], findings: [], unchecked: [] };
  for (let integration of names) {
    let dir = path.join(base, integration);
    if (!existsSync(path.join(dir, 'package.json'))) continue;
    result.integrations++;
    let { tools, unchecked } = findTools(new Project(dir));
    let at = (file: string) => path.posix.join('integrations', integration, file);
    for (let tool of tools) {
      tool.file = at(tool.file);
      for (let e of tool.effects) e.file = at(e.file);
      result.tools.push({ ...tool, integration });
      result.findings.push(...checkTool(integration, tool));
    }
    result.unchecked.push(...unchecked.map(u => ({ ...u, file: at(u.file), integration })));
  }
  return result;
}
