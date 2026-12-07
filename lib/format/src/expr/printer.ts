/**
 * Expression text printed from a tree. A parsed expression becomes a
 * `PrintNode` tree that keeps each literal as it was written (a number's
 * digits and unit, a name, a quoted text); a tree changed or built by code
 * prints back as grammar-1 text, with the parentheses its structure needs
 * and one space around each binary operator (`16.2 mm / sqrt(3)`).
 */
import type { BinaryOperator, Node } from './parser';
import { parseExpression } from './parser';
import { tokenize } from './tokenizer';

export type PrintNode =
  | { kind: 'number'; digits: string; unit?: string }
  | { kind: 'literal'; text: string }
  | { kind: 'call'; name: string; args: PrintNode[] }
  | { kind: 'member'; object: PrintNode; axis: 0 | 1 | 2 }
  | { kind: 'unary'; op: '-' | '!'; operand: PrintNode }
  | { kind: 'binary'; op: BinaryOperator; left: PrintNode; right: PrintNode }
  | { kind: 'logical'; op: '&&' | '||'; left: PrintNode; right: PrintNode }
  | { kind: 'conditional'; test: PrintNode; then: PrintNode; otherwise: PrintNode };

/**
 * A text literal of `value`: quoted, with a quote and a backslash escaped
 * (the grammar's only escapes); every other character is written as itself.
 */
export function textNode(value: string): PrintNode {
  return { kind: 'literal', text: `"${value.replace(/["\\]/g, (c) => `\\${c}`)}"` };
}

/** `value` as grammar-1 text literal. */
export const textLiteral = (value: string): string => printExpression(textNode(value));

/** A number literal, with the unit written after it (`mm`, `[mm/deg]`) or none. */
export function numberNode(digits: string, unit?: string): PrintNode {
  return unit === undefined ? { kind: 'number', digits } : { kind: 'number', digits, unit };
}

/**
 * The print tree of `node`, parsed from `source`; `map` may give a node of
 * its own for any parsed node (its children are not visited then).
 */
export function printTreeOf(
  node: Node,
  source: string,
  map: (node: Node, tree: (child: Node) => PrintNode) => PrintNode | undefined = () => undefined,
): PrintNode {
  const tree = (n: Node): PrintNode => {
    const mapped = map(n, tree);
    if (mapped) return mapped;
    switch (n.kind) {
      case 'number': {
        const text = source.slice(n.start, n.end);
        const digits = tokenize(text)[0] as { text: string; end: number };
        const unit = text.slice(digits.end).trim();
        return numberNode(digits.text, unit === '' ? undefined : unit);
      }
      case 'boolean':
      case 'text':
      case 'constant':
      case 'name':
        return { kind: 'literal', text: source.slice(n.start, n.end) };
      case 'call':
        return { kind: 'call', name: n.name, args: n.args.map(tree) };
      case 'member':
        return { kind: 'member', object: tree(n.object), axis: n.axis };
      case 'unary':
        return { kind: 'unary', op: n.op, operand: tree(n.operand) };
      case 'binary':
        return { kind: 'binary', op: n.op, left: tree(n.left), right: tree(n.right) };
      case 'logical':
        return { kind: 'logical', op: n.op, left: tree(n.left), right: tree(n.right) };
      case 'conditional':
        return { kind: 'conditional', test: tree(n.test), then: tree(n.then), otherwise: tree(n.otherwise) };
    }
  };
  return tree(node);
}

/** How tightly each form binds, as the parser reads it: higher binds tighter. */
function precedence(node: PrintNode): number {
  switch (node.kind) {
    case 'conditional':
      return 0;
    case 'logical':
      return node.op === '||' ? 1 : 2;
    case 'binary':
      if (node.op === '+' || node.op === '-') return 4;
      if (node.op === '*' || node.op === '/' || node.op === '%') return 5;
      if (node.op === '^') return 7;
      return 3;
    case 'unary':
      return 6;
    default:
      return 8;
  }
}

/** Grammar-1 text of a print tree. */
export function printExpression(node: PrintNode): string {
  const at = (child: PrintNode, least: number) => {
    const text = printExpression(child);
    return precedence(child) < least ? `(${text})` : text;
  };
  switch (node.kind) {
    case 'number':
      return node.unit === undefined ? node.digits : `${node.digits} ${node.unit}`;
    case 'literal':
      return node.text;
    case 'call':
      return `${node.name}(${node.args.map(printExpression).join(', ')})`;
    case 'member':
      return `${at(node.object, 8)}.${'xyz'[node.axis] as string}`;
    case 'unary':
      return `${node.op}${at(node.operand, 6)}`;
    case 'conditional':
      return `${at(node.test, 1)} ? ${printExpression(node.then)} : ${printExpression(node.otherwise)}`;
    case 'logical':
    case 'binary': {
      const p = precedence(node);
      // `^` takes a postfix base and a unary exponent; a comparison takes sums; others group from the left.
      if (node.kind === 'binary' && node.op === '^') return `${at(node.left, 8)}^${at(node.right, 6)}`;
      if (p === 3) return `${at(node.left, 4)} ${node.op} ${at(node.right, 4)}`;
      return `${at(node.left, p)} ${node.op} ${at(node.right, p + 1)}`;
    }
  }
}

/**
 * `text` negated, printed from its tree: a leading minus is taken off, else
 * one is put on (`2` and `-2`, `teeth / 20` and `-(teeth / 20)`). `bound`
 * are the names the text uses, which never read as units.
 */
export function negateExpression(text: string, bound: Iterable<string> = []): string {
  const tree = printTreeOf(parseExpression(text, bound), text);
  return printExpression(
    tree.kind === 'unary' && tree.op === '-' ? tree.operand : { kind: 'unary', op: '-', operand: tree },
  );
}
