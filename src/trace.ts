// Walks from a tool's handler through the integration's own functions and client methods to
// the requests it can send, keeping the call chain so a person can check each claim.
import path from 'node:path';
import ts from 'typescript';
import {
  isFunctionNode, lineOf, propertyName, returnedObject, unwrap,
  type FunctionNode, type Method, type Project, type SourceModule
} from './project.ts';
import { isDeleteVerb, namesDelete } from './words.ts';

export type Effect = {
  kind: 'read' | 'post' | 'write' | 'delete';
  detail: string;
  file: string;
  line: number;
  chain: string[];
  /**
   * We may have over-reached: the method name matched several classes, or the call went
   * through a dispatcher (`invoke('get_flow', ctx)`) that holds every tool's logic.
   */
  ambiguous: boolean;
};

const VERBS: Record<string, Effect['kind']> = {
  get: 'read', head: 'read', post: 'post', put: 'write', patch: 'write', delete: 'delete'
};
const HTTP_RECEIVER = /(axios|http|api|client|rest|request|fetcher|instance)$/i;
const REQUEST_FUNCTION = /(request|fetch|call|send|http|api|axios|json|^req)/i;
const MAX_DEPTH = 8;

type Scope = { module: SourceModule; className?: string; locals: Map<string, string> };

export function traceEffects(
  project: Project, handler: ts.Node, module: SourceModule, toolKey: string
): Effect[] {
  let effects: Effect[] = [];
  let visited = new Set<ts.Node>();

  function enter(fn: FunctionNode, scope: Scope, chain: string[], ambiguous: boolean) {
    if (visited.has(fn) || chain.length > MAX_DEPTH || !fn.body) return;
    visited.add(fn);
    visit(fn.body, { ...scope, locals: new Map() }, chain, ambiguous);
  }

  function visit(node: ts.Node, scope: Scope, chain: string[], ambiguous: boolean) {
    // Defining an object of functions does not run them. They are entered when called.
    if (isFunctionNode(node) && isUncalledMember(node)) return;

    let record = (kind: Effect['kind'], detail: string, at: ts.Node = node) =>
      effects.push({
        kind, detail, chain, ambiguous,
        file: path.relative(project.dir, scope.module.file),
        line: lineOf(at)
      });

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      let className = classOf(project, node.initializer, scope.module);
      if (className) scope.locals.set(node.name.text, className);
    }

    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      let name = node.expression.text;
      if (/^(Batch)?Delete\w*(Command|Request)$/.test(name)) record('delete', `new ${name}`);
    }

    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      for (let field of graphqlMutations(node.getText())) {
        record(isDeleteVerb(field) ? 'delete' : 'write', `GraphQL mutation ${field}`);
      }
    }

    if (ts.isCallExpression(node)) {
      let targets = resolveCall(project, node, scope);
      let name = calleeName(node);
      let dispatches = node.arguments.some(a => ts.isStringLiteralLike(a) && a.text === toolKey);
      for (let t of targets) {
        enter(t.fn, { module: t.module, className: t.className, locals: new Map() },
          [...chain, t.label], ambiguous || dispatches || targets.length > 1);
      }
      for (let [kind, detail] of requests(node, name, targets.length > 0)) record(kind, detail);

      // Handlers are sometimes passed by name: `withClient(ctx, removeThing)`.
      for (let arg of node.arguments) {
        if (!ts.isIdentifier(arg)) continue;
        let found = project.resolve(scope.module, arg.text);
        if (found && isFunctionNode(found.node)) {
          enter(found.node, { module: found.module, locals: new Map() }, [...chain, arg.text], ambiguous);
        }
      }
    }
    // A GraphQL document or route is often a module-level constant.
    if (ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node.parent)) {
      let found = project.resolve(scope.module, node.text);
      if (found && !visited.has(found.node) &&
        (ts.isStringLiteralLike(found.node) || ts.isTemplateExpression(found.node))) {
        visited.add(found.node);
        visit(found.node, { module: found.module, locals: new Map() }, chain, ambiguous);
      }
    }
    ts.forEachChild(node, child => visit(child, scope, chain, ambiguous));
  }

  let start = unwrap(handler);
  if (ts.isIdentifier(start)) {
    let found = project.resolve(module, start.text);
    if (found && isFunctionNode(found.node)) {
      enter(found.node, { module: found.module, locals: new Map() }, [], false);
    }
  } else if (isFunctionNode(start)) {
    enter(start, { module, locals: new Map() }, [], false);
  } else {
    visit(start, { module, locals: new Map() }, [], false);
  }
  return effects;
}

function isUncalledMember(fn: FunctionNode): boolean {
  let node: ts.Node = fn;
  let insideObject = false;
  while (
    ts.isPropertyAssignment(node.parent) ||
    ts.isObjectLiteralExpression(node.parent) ||
    ts.isParenthesizedExpression(node.parent) ||
    ts.isAsExpression(node.parent)
  ) {
    node = node.parent;
    insideObject ||= ts.isObjectLiteralExpression(node);
  }
  return insideObject && !ts.isCallExpression(node.parent);
}

function calleeName(call: ts.CallExpression): string {
  let callee = unwrap(call.expression);
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return '';
}

type Target = { fn: FunctionNode; module: SourceModule; className?: string; label: string };

function resolveCall(project: Project, call: ts.CallExpression, scope: Scope): Target[] {
  let callee = unwrap(call.expression);
  if (ts.isIdentifier(callee)) {
    let found = project.resolve(scope.module, callee.text);
    return found && isFunctionNode(found.node)
      ? [{ fn: found.node, module: found.module, label: callee.text }]
      : [];
  }
  if (!ts.isPropertyAccessExpression(callee)) return [];

  let candidates = project.methods.get(callee.name.text) ?? [];
  let toTarget = (m: Method): Target => ({
    fn: m.fn, module: m.module, className: m.className, label: `${m.className}.${m.name}`
  });
  let receiver = unwrap(callee.expression);

  let className: string | undefined;
  if (receiver.kind === ts.SyntaxKind.ThisKeyword) className = scope.className;
  else if (ts.isIdentifier(receiver)) {
    className = scope.locals.get(receiver.text) ??
      (project.resolve(scope.module, receiver.text)?.node.kind === ts.SyntaxKind.ClassDeclaration
        ? receiver.text : undefined);
  } else className = classOf(project, receiver, scope.module);

  for (let c = className, hops = 0; c && hops < 5; hops++) {
    let hit = candidates.find(m => m.className === c);
    if (hit) return [toTarget(hit)];
    c = project.superclassOf(c, candidates[0]?.module ?? scope.module);
  }
  if (className) return [];
  // `this.axios.get`, `this.http.delete`: a transport, never one of our own methods.
  if (/^(axios|http|instance)$/i.test(lastName(receiver))) return [];
  // Verb names collide with Map/Set/axios, so only guess for descriptive names.
  if (callee.name.text.toLowerCase() in VERBS) return [];
  return candidates.map(toTarget);
}

/** `new X()`, `X.forContext()`, or a local factory that returns `new X()`. */
function classOf(project: Project, node: ts.Node, module: SourceModule, depth = 0): string | undefined {
  let value = unwrap(node);
  if (ts.isNewExpression(value) && ts.isIdentifier(value.expression)) return value.expression.text;
  if (!ts.isCallExpression(value) || depth > 2) return undefined;
  let callee = unwrap(value.expression);
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    let owner = project.resolve(module, callee.expression.text)?.node;
    return owner && ts.isClassDeclaration(owner) ? owner.name?.text : undefined;
  }
  if (!ts.isIdentifier(callee)) return undefined;
  let factory = project.resolve(module, callee.text);
  if (!factory || !isFunctionNode(factory.node) || !factory.node.body) return undefined;
  if (returnedObject(factory.node)) return callee.text;
  if (!ts.isBlock(factory.node.body)) return classOf(project, factory.node.body, factory.module, depth + 1);
  for (let s of factory.node.body.statements) {
    if (ts.isReturnStatement(s) && s.expression) {
      return classOf(project, s.expression, factory.module, depth + 1);
    }
  }
  return undefined;
}

function requests(
  call: ts.CallExpression, name: string, resolved: boolean
): [Effect['kind'], string][] {
  let out: [Effect['kind'], string][] = [];
  let callee = unwrap(call.expression);
  let args = [...call.arguments];
  let add = (verb: string, route: ts.Node | undefined) => {
    let kind = VERBS[verb.toLowerCase()];
    if (!kind) return;
    let text = route ? routeText(route) : '';
    // RPC-style APIs delete with POST /things/delete or POST things.delete.
    if (kind !== 'read' && kind !== 'delete' && routeDeletes(text)) kind = 'delete';
    out.push([kind, `${verb.toUpperCase()} ${text}`.trim()]);
  };

  if (!resolved && ts.isPropertyAccessExpression(callee) && name.toLowerCase() in VERBS) {
    let receiver = lastName(unwrap(callee.expression));
    if (HTTP_RECEIVER.test(receiver) || (args[0] && routeText(args[0]).includes('/'))) {
      add(name, args[0]);
    }
  }
  // request('DELETE', path) or request(path, 'DELETE')
  if (REQUEST_FUNCTION.test(name)) {
    for (let i of [0, 1, 2]) {
      let arg = args[i];
      for (let verb of arg ? verbLiterals(arg) : []) add(verb, args[i === 0 ? 1 : 0]);
    }
  }
  // fetch(url, { method: 'DELETE' }) or request({ method, url })
  for (let arg of args) {
    let obj = unwrap(arg);
    if (!ts.isObjectLiteralExpression(obj)) continue;
    let prop = (wanted: string) => obj.properties.find(
      (p): p is ts.PropertyAssignment =>
        ts.isPropertyAssignment(p) && propertyName(p.name) === wanted);
    let method = prop('method');
    if (!method) continue;
    let route = prop('url')?.initializer ?? prop('path')?.initializer ??
      (args[0] !== arg ? args[0] : undefined);
    for (let verb of verbLiterals(method.initializer)) add(verb, route);
  }
  return out;
}

/** String verbs in an expression, including both sides of `a ? 'PUT' : 'DELETE'`. */
function verbLiterals(node: ts.Node): string[] {
  let value = unwrap(node);
  if (ts.isStringLiteralLike(value)) return value.text.toLowerCase() in VERBS ? [value.text] : [];
  if (ts.isConditionalExpression(value)) {
    return [...verbLiterals(value.whenTrue), ...verbLiterals(value.whenFalse)];
  }
  return [];
}

function routeText(node: ts.Node): string {
  let value = unwrap(node);
  if (ts.isStringLiteralLike(value)) return value.text;
  if (ts.isTemplateExpression(value)) return value.getText().slice(1, -1);
  return '';
}

function routeDeletes(route: string): boolean {
  let last = route.split('?')[0]!.replace(/\$\{[^}]*\}/g, ':x').split(/[/.]/)
    .filter(s => s && !s.startsWith(':')).at(-1);
  return last !== undefined && namesDelete(last);
}

function lastName(node: ts.Node): string {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isCallExpression(node)) return lastName(unwrap(node.expression));
  return '';
}

function graphqlMutations(text: string): string[] {
  return [...text.matchAll(/\bmutation\b\s*\w*\s*(?:\([^{]*\))?\s*\{\s*(?:\w+\s*:\s*)?(\w+)/g)].map(
    m => m[1]!
  );
}
