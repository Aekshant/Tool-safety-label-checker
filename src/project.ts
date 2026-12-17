// Loads one integration's source and answers "what does this name refer to?".
// Purely syntactic: it needs no install, no build and no type information.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export type FunctionNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration;

type ImportBinding = { file: string; name: string };

export type SourceModule = {
  file: string;
  ast: ts.SourceFile;
  imports: Map<string, ImportBinding>;
  values: Map<string, ts.Node>;
  classes: Map<string, ts.ClassDeclaration>;
  reexports: { file: string; names: Map<string, string> | null }[];
};

export type Method = { name: string; className: string; fn: FunctionNode; module: SourceModule };

export class Project {
  readonly modules = new Map<string, SourceModule>();
  readonly methods = new Map<string, Method[]>();
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    for (let file of listSources(path.join(dir, 'src'))) {
      let module = parseModule(file);
      this.modules.set(file, module);
      for (let [className, node] of module.classes) {
        for (let member of node.members) {
          this.addMethod(className, member, module);
        }
      }
      // `function createClient() { return { deleteRow: async () => ... } }` acts as a class.
      for (let [factory, node] of module.values) {
        let returned = isFunctionNode(node) && returnedObject(node);
        if (!returned) continue;
        for (let member of returned.properties) this.addMethod(factory, member, module);
      }
    }
  }

  private addMethod(
    className: string,
    member: ts.ClassElement | ts.ObjectLiteralElementLike,
    module: SourceModule
  ) {
    let fn = memberFunction(member);
    let name = member.name && propertyName(member.name);
    if (!fn || !name) return;
    let list = this.methods.get(name) ?? [];
    list.push({ name, className, fn, module });
    this.methods.set(name, list);
  }

  /** Follows imports, re-exports and `const a = b` to the node that defines a name. */
  resolve(
    module: SourceModule,
    name: string,
    seen = new Set<string>()
  ): { node: ts.Node; module: SourceModule } | undefined {
    let id = `${module.file}#${name}`;
    if (seen.has(id)) return undefined;
    seen.add(id);

    let local = module.values.get(name) ?? module.classes.get(name);
    if (local) {
      let value = unwrap(local);
      if (ts.isIdentifier(value)) return this.resolve(module, value.text, seen);
      return { node: value, module };
    }
    let binding = module.imports.get(name);
    if (binding) {
      let target = this.modules.get(binding.file);
      return target && this.resolve(target, binding.name, seen);
    }
    for (let reexport of module.reexports) {
      let source = reexport.names ? reexport.names.get(name) : name;
      let target = source && this.modules.get(reexport.file);
      let found = target && source && this.resolve(target, source, seen);
      if (found) return found;
    }
    return undefined;
  }

  superclassOf(className: string, module: SourceModule): string | undefined {
    let node = this.resolve(module, className)?.node;
    if (!node || !ts.isClassDeclaration(node)) return undefined;
    let clause = node.heritageClauses?.find(c => c.token === ts.SyntaxKind.ExtendsKeyword);
    let base = clause?.types[0]?.expression;
    return base && ts.isIdentifier(base) ? base.text : undefined;
  }
}

function listSources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && /\.ts$/.test(e.name) && !/\.(test|spec|d)\.ts$/.test(e.name))
    .map(e => path.join(e.parentPath, e.name))
    .filter(f => !f.includes('node_modules') && !f.includes('__tests__'))
    .sort();
}

function parseModule(file: string): SourceModule {
  let ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let module: SourceModule = {
    file,
    ast,
    imports: new Map(),
    values: new Map(),
    classes: new Map(),
    reexports: []
  };
  for (let statement of ast.statements) {
    if (ts.isImportDeclaration(statement)) {
      let target = resolveRelative(file, statement.moduleSpecifier);
      let clause = statement.importClause;
      if (!target || !clause) continue;
      if (clause.name) module.imports.set(clause.name.text, { file: target, name: 'default' });
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (let el of clause.namedBindings.elements) {
          module.imports.set(el.name.text, {
            file: target,
            name: (el.propertyName ?? el.name).text
          });
        }
      }
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      let target = resolveRelative(file, statement.moduleSpecifier);
      if (!target) continue;
      let names: Map<string, string> | null = null;
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        names = new Map(
          statement.exportClause.elements.map(e => [e.name.text, (e.propertyName ?? e.name).text])
        );
      }
      module.reexports.push({ file: target, names });
    } else if (ts.isVariableStatement(statement)) {
      for (let d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) module.values.set(d.name.text, d.initializer);
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      module.values.set(statement.name.text, statement);
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      module.classes.set(statement.name.text, statement);
    }
  }
  return module;
}

function resolveRelative(from: string, specifier: ts.Expression): string | undefined {
  if (!ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) return undefined;
  let base = path.resolve(path.dirname(from), specifier.text.replace(/\.js$/, ''));
  return [`${base}.ts`, path.join(base, 'index.ts'), base].find(
    f => f.endsWith('.ts') && existsSync(f)
  );
}

/** The object literal a function returns, directly or through a local `const`. */
export function returnedObject(fn: FunctionNode): ts.ObjectLiteralExpression | undefined {
  if (!fn.body) return undefined;
  if (!ts.isBlock(fn.body)) {
    let value = unwrap(fn.body);
    return ts.isObjectLiteralExpression(value) ? value : undefined;
  }
  let last = fn.body.statements.findLast(ts.isReturnStatement);
  let value = last?.expression && unwrap(last.expression);
  if (value && ts.isIdentifier(value)) {
    let name = value.text;
    for (let s of fn.body.statements) {
      if (!ts.isVariableStatement(s)) continue;
      let d = s.declarationList.declarations.find(
        x => ts.isIdentifier(x.name) && x.name.text === name
      );
      if (d?.initializer) value = unwrap(d.initializer);
    }
  }
  return value && ts.isObjectLiteralExpression(value) ? value : undefined;
}

function memberFunction(
  member: ts.ClassElement | ts.ObjectLiteralElementLike
): FunctionNode | undefined {
  if (ts.isMethodDeclaration(member) && member.body) return member;
  if (
    (ts.isPropertyDeclaration(member) || ts.isPropertyAssignment(member)) &&
    member.initializer
  ) {
    let value = unwrap(member.initializer);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
  }
  return undefined;
}

export function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isPrivateIdentifier(name)) {
    return name.text;
  }
  return undefined;
}

export function unwrap(node: ts.Node): ts.Node {
  while (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

export function isFunctionNode(node: ts.Node): node is FunctionNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

export function lineOf(node: ts.Node): number {
  let source = node.getSourceFile();
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}
