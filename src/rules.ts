import type { Effect } from './trace.ts';
import type { Tool } from './tools.ts';
import { isDeleteVerb, namesDelete, startsWithWrite, words } from './words.ts';

export type Rule =
  | 'delete-not-destructive'
  | 'readonly-but-writes'
  | 'contradictory-labels'
  | 'missing-label'
  | 'action-can-delete'
  | 'sends-delete-request';

/**
 * error:  the name and the code agree that the label is wrong.
 * warning: no label at all, or a multi-action tool whose delete option is not declared.
 * review: only one signal, or a judgement call. Never fails a build.
 */
export type Severity = 'error' | 'warning' | 'review';

export type Finding = {
  rule: Rule;
  severity: Severity;
  integration: string;
  key: string;
  file: string;
  line: number;
  labels: { readOnly: Tool['readOnly'] | null; destructive: Tool['destructive'] | null };
  message: string;
  evidence: Pick<Effect, 'detail' | 'file' | 'line' | 'chain'> | null;
};

export function checkTool(integration: string, tool: Tool): Finding[] {
  let { readOnly, destructive } = tool;
  let make = (rule: Rule, severity: Severity, message: string, effect?: Effect): Finding => ({
    rule, severity, integration, message,
    key: tool.key,
    file: tool.file,
    line: tool.line,
    labels: { readOnly: readOnly ?? null, destructive: destructive ?? null },
    evidence: effect
      ? { detail: effect.detail, file: effect.file, line: effect.line, chain: effect.chain }
      : null
  });

  let findings: Finding[] = [];
  // Over-reaching evidence may support what a name already says, but never stands alone.
  let saysDelete = isDeleteVerb(tool.key) || tool.actions.some(isDeleteVerb);
  let all = tool.effects;
  let effects = saysDelete ? all : all.filter(e => !e.ambiguous);
  let deletes = best(effects, e => e.kind === 'delete');
  let writes = deletes ?? best(effects, e => e.kind === 'write') ??
    (startsWithWrite(tool.key) ? best(effects, e => e.kind === 'post') : undefined);

  if (readOnly === true && destructive === true) {
    findings.push(make('contradictory-labels', 'error', 'labelled both readOnly and destructive'));
  }

  if (readOnly === true && writes) {
    // POST is also used to compute or search, so it needs a person to look.
    let sure = !writes.ambiguous && writes.kind !== 'post' && startsWithWrite(tool.key);
    findings.push(make('readonly-but-writes', sure ? 'error' : 'review',
      `labelled readOnly but sends ${writes.detail}`, writes));
  } else if (destructive !== true && destructive !== 'unknown') {
    let state = destructive === false ? 'destructive: false' : 'no destructive label';
    // Purging a cache loses nothing permanent.
    let clearsCache = words(tool.key).includes('cache');
    // `removeUserFromGroup` behind a "delete" option is not proof; `deleteUser` is.
    let confirmed = best(effects, e => e.kind === 'delete' && !e.ambiguous &&
      (e.chain.length === 0 || e.chain.some(c => namesDelete(c.split('.').at(-1)!))));
    let deleteAction = tool.actions.find(isDeleteVerb);
    if (isDeleteVerb(tool.key)) {
      findings.push(deletes && !clearsCache
        ? make('delete-not-destructive', 'error', `deletes (${deletes.detail}) but has ${state}`, deletes)
        : make('delete-not-destructive', 'review', `named as a delete but has ${state}`, deletes));
    } else if (deleteAction && confirmed) {
      findings.push(make('action-can-delete', 'warning',
        `"${deleteAction}" option deletes (${confirmed.detail}) but has ${state}`, confirmed));
    } else if (deletes) {
      findings.push(make('sends-delete-request', 'review', `can send ${deletes.detail} but has ${state}`, deletes));
    }
  }

  if (readOnly === undefined && destructive === undefined &&
    !findings.some(f => f.severity !== 'review')) {
    let guess = deletes ? 'destructive' : writes ? 'write'
      : effects.length && effects.every(e => e.kind === 'read') ? 'read-only' : 'unclear';
    findings.push(make('missing-label', 'warning', `no label; code looks ${guess}`, writes ?? effects[0]));
  }
  return findings;
}

/** Prefers evidence we resolved exactly, then the shortest call chain. */
function best(effects: Effect[], test: (e: Effect) => boolean): Effect | undefined {
  return effects.filter(test).sort(
    (a, b) => Number(a.ambiguous) - Number(b.ambiguous) || a.chain.length - b.chain.length
  )[0];
}
