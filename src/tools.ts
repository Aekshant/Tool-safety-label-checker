// Finds `SlateTool.create(spec, {...})` calls and reads their key and tags.
import path from 'node:path';
import ts from 'typescript';
import { lineOf, propertyName, unwrap, type Project, type SourceModule } from './project.ts';
import { traceEffects, type Effect } from './trace.ts';
import { isDeleteVerb } from './words.ts';

/** `undefined` = not written in the source. `'unknown'` = written, but not statically readable. */
export type Label = boolean | undefined | 'unknown';

export type Tool = {
  key: string;
  name: string;
  file: string;
  line: number;
  readOnly: Label;
  destructive: Label;
  /** Values of fields that choose an operation: `action: z.enum(['create', 'delete'])`. */
  actions: string[];
  effects: Effect[];
};

export type Unchecked = { file: string; line: number; reason: string };

export function findTools(project: Project): { tools: Tool[]; unchecked: Unchecked[] } {
  let tools: Tool[] = [];
  let unchecked: Unchecked[] = [];

  for (let module of project.modules.values()) {
    if (!module.ast.text.includes('SlateTool.create')) continue;
    let file = path.relative(project.dir, module.file);

    let visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText() === 'SlateTool.create') {
        let tool = readTool(project, module, node, file);
        if (tool) tools.push(tool);
        else {
          unchecked.push({
            file,
            line: lineOf(node),
            reason: 'built by a helper: key is not a string literal here'
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(module.ast);
  }
  return { tools, unchecked };
}

function readTool(
  project: Project, module: SourceModule, call: ts.CallExpression, file: string
): Tool | undefined {
  let params = call.arguments[1] && unwrap(call.arguments[1]);
  if (!params || !ts.isObjectLiteralExpression(params)) return undefined;
  let key = stringValue(project, module, property(params, 'key'));
  if (!key) return undefined;

  let chain = builderCalls(call);
  let handler = chain.get('handleInvocation') ?? chain.get('handlePublicInvocation');
  let input = chain.get('input');
  return {
    key,
    name: stringValue(project, module, property(params, 'name')) ?? key,
    file,
    line: lineOf(params),
    ...readTags(project, module, params),
    actions: input ? enumValues(project, module, input) : [],
    effects: handler ? traceEffects(project, handler, module, key) : []
  };
}

function readTags(project: Project, module: SourceModule, params: ts.ObjectLiteralExpression) {
  let hasSpread = params.properties.some(ts.isSpreadAssignment);
  let tags = property(params, 'tags');
  if (!tags) {
    let value: Label = hasSpread ? 'unknown' : undefined;
    return { readOnly: value, destructive: value };
  }
  return {
    readOnly: labelIn(project, module, tags, 'readOnly'),
    destructive: labelIn(project, module, tags, 'destructive')
  };
}

function labelIn(
  project: Project, module: SourceModule, node: ts.Node, name: string, depth = 0
): Label {
  let value = unwrap(node);
  if (ts.isIdentifier(value) && depth < 5) {
    if (value.text === 'undefined') return undefined;
    let found = project.resolve(module, value.text);
    return found ? labelIn(project, found.module, found.node, name, depth + 1) : 'unknown';
  }
  if (!ts.isObjectLiteralExpression(value)) return 'unknown';

  let label: Label = undefined;
  for (let p of value.properties) {
    if (ts.isSpreadAssignment(p)) {
      let spread = labelIn(project, module, p.expression, name, depth + 1);
      if (spread !== undefined) label = spread;
    } else if (ts.isPropertyAssignment(p) && propertyName(p.name) === name) {
      label = booleanValue(project, module, p.initializer);
    } else if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) {
      label = booleanValue(project, module, p.name);
    }
  }
  return label;
}

function booleanValue(project: Project, module: SourceModule, node: ts.Node): Label {
  let value = unwrap(node);
  if (ts.isIdentifier(value)) {
    if (value.text === 'undefined') return undefined;
    value = project.resolve(module, value.text)?.node ?? value;
  }
  if (value.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (value.kind === ts.SyntaxKind.FalseKeyword) return false;
  return 'unknown';
}

function property(obj: ts.ObjectLiteralExpression, name: string): ts.Node | undefined {
  for (let p of obj.properties) {
    if (ts.isPropertyAssignment(p) && propertyName(p.name) === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
  }
  return undefined;
}

function stringValue(
  project: Project, module: SourceModule, node: ts.Node | undefined
): string | undefined {
  let value = node && unwrap(node);
  if (value && ts.isIdentifier(value)) value = project.resolve(module, value.text)?.node;
  return value && ts.isStringLiteralLike(value) ? value.text : undefined;
}

/** For `create(...).input(a).output(b).handleInvocation(c)`, maps method name to argument. */
function builderCalls(call: ts.CallExpression): Map<string, ts.Node> {
  let calls = new Map<string, ts.Node>();
  let node: ts.Node = call;
  while (ts.isPropertyAccessExpression(node.parent) && ts.isCallExpression(node.parent.parent)) {
    let next: ts.CallExpression = node.parent.parent;
    if (next.arguments[0]) calls.set(node.parent.name.text, next.arguments[0]);
    node = next;
  }
  return calls;
}

function enumValues(project: Project, module: SourceModule, schema: ts.Node): string[] {
  let found = new Set<string>();
  let seen = new Set<ts.Node>();
  let visit = (node: ts.Node, from: SourceModule, depth: number): void => {
    if (seen.has(node) || depth > 4) return;
    seen.add(node);
    // Skip enums that hold data, such as a list of webhook event names.
    if (ts.isPropertyAssignment(node) && depth <= 4) {
      let field = propertyName(node.name) ?? '';
      if (/(action|operation|command|mode|method|intent)$/i.test(field)) collect(node.initializer, from);
      // `delete: z.boolean()` is an action too.
      if (isDeleteVerb(field) && node.initializer.getText().includes('boolean(')) found.add(field);
    }
    if (ts.isIdentifier(node)) {
      let target = project.resolve(from, node.text);
      if (target) visit(target.node, target.module, depth + 1);
    }
    ts.forEachChild(node, child => visit(child, from, depth));
  };
  let collect = (node: ts.Node, from: SourceModule, depth = 0): void => {
    if (ts.isCallExpression(node) && /^z\.(enum|literal)$/.test(node.expression.getText().replace(/\s/g, ''))) {
      let arg = node.arguments[0] && unwrap(node.arguments[0]);
      if (arg && ts.isIdentifier(arg)) arg = project.resolve(from, arg.text)?.node;
      if (arg && ts.isStringLiteralLike(arg)) found.add(arg.text);
      if (arg && ts.isArrayLiteralExpression(arg)) {
        for (let e of arg.elements) if (ts.isStringLiteralLike(e)) found.add(e.text);
      }
    }
    if (ts.isIdentifier(node)) {
      let target = project.resolve(from, node.text);
      if (target && depth < 3) collect(target.node, target.module, depth + 1);
    }
    ts.forEachChild(node, child => collect(child, from, depth));
  };
  visit(schema, module, 0);
  return [...found];
}
