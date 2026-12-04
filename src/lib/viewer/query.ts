// Queries for the data viewer: a JSONPath subset (RFC 9535) when the query starts with `$`, and a
// jq-lite when it starts with `.`. A hand-written parser and a lazy evaluator: nothing is ever
// evaluated as code, no regular expression is built from the query, and walks stop at the limit.
import { childPath } from "../json-viewer";

/* Public API */

export interface JsonPathQuery {
  syntax: "jsonpath";
  source: string;
  path: PathExpr;
}

export interface JqQuery {
  syntax: "jq";
  source: string;
  expr: JqExpr;
}

export type Query = JsonPathQuery | JqQuery;

export type ParseResult = { ok: true; query: Query } | { ok: false; error: string; at: number };

export interface QueryHit {
  /** JSONPath-normalized, like the tree's "copy path": `$.items[3].name`, `$["a b"]`. */
  path: string;
  value: unknown;
  /**
   * The value is computed (a jq slice, map, keys, length, not or literal, or read inside one): it
   * comes from the node at `path` but is not located there, so paths inside it are relative to it.
   */
  computed?: true;
}

export interface QueryReport {
  hits: QueryHit[];
  /** The evaluation ran out of steps (the query was too expensive): there may be more hits. */
  truncated: boolean;
}

/** A compact description of both syntaxes (for people and for a model writing queries). */
export const QUERY_GRAMMAR = `Two query syntaxes, picked by the first character.
JSONPath (RFC 9535 subset), starts with $:
  $.name  $['name with spaces']  $["x"]   child by name
  $[0]  $[-1]                             array index (negative counts from the end)
  $[*]  $.*                               every child
  $..name  $..*  $..[0]                   descendants (any depth)
  $[1:3]  $[::2]  $[::-1]                 slices [start:end:step]
  $[0,2]  $['a','b']                      unions
  $.items[?@.price > 10]  [?(@.ok == true)]  filters on the children of a node
    @ is the current child, $ the root; operators == != < <= > >= && || ! and ( )
    [?@.isbn] keeps children that have the member; length(@.tags) > 2 counts a string, array or object
    literals: numbers, 'single' or "double" quoted strings, true, false, null
jq-lite, starts with .:
  .  .a.b  .["a b"]  .[0]  .[-1]  .[2:4]  .[]  .a[]  ..   paths, iteration, recursion
  f | g                                    pipe
  select(.price > 10 and .ok)              keep inputs where the condition holds
    conditions: == != < <= > >=, and / or / not (also && || !), parentheses, (.tags | length) > 2
  map(f)  keys  length  not                built-ins
  "text"  42  true  false  null            literals
Not supported: regular expressions (match, test, search), other functions, assignments, variables,
string interpolation, object or array construction. < and > compare numbers with numbers and
strings with strings only. A missing member reads as null in jq-lite and as nothing in JSONPath.`;

/** Characters a query may hold. */
export const MAX_QUERY_CHARS = 4000;

/** Parses a query; `at` is the 0-based offset of the problem. */
export function parseQuery(src: string): ParseResult {
  if (src.length > MAX_QUERY_CHARS)
    return { ok: false, error: `Query too long (more than ${MAX_QUERY_CHARS.toLocaleString("en-US")} characters)`, at: MAX_QUERY_CHARS };
  const c = new Cursor(src);
  try {
    c.ws();
    if (c.eof()) throw c.fail("Enter a query");
    let query: Query;
    if (c.peek() === "$") {
      c.pos++;
      query = { syntax: "jsonpath", source: src, path: { root: "$", segments: parseSegments(c) } };
    } else if (c.peek() === ".") {
      query = { syntax: "jq", source: src, expr: parsePipe(c) };
    } else throw c.fail("Query must start with $ (JSONPath) or . (jq)");
    c.ws();
    if (!c.eof()) throw c.unexpected();
    return { ok: true, query };
  } catch (e) {
    if (e instanceof QueryError) return { ok: false, error: e.message, at: e.at };
    throw e;
  }
}

/** Runs a parsed query on a value: up to `limit` hits, in document order (runQueryReport also says if it stopped early). */
export function runQuery(query: Query, value: unknown, limit = 10_000): QueryHit[] {
  return runQueryReport(query, value, limit).hits;
}

/** Runs a parsed query on a value: up to `limit` hits, and whether the step budget ran out before the end. */
export function runQueryReport(query: Query, value: unknown, limit = 10_000): QueryReport {
  const hits: QueryHit[] = [];
  if (limit <= 0) return { hits, truncated: false };
  const root: QueryHit = { path: "$", value };
  steps = 0;
  let truncated = false;
  try {
    const results = query.syntax === "jsonpath" ? evalPath(query.path, root, root) : evalJq(query.expr, root);
    for (const hit of results) {
      hits.push(hit);
      if (hits.length >= limit) break;
    }
  } catch (e) {
    if (e !== BUDGET_SPENT) throw e;
    truncated = true;
  }
  return { hits, truncated };
}

/* AST */

type Selector =
  | { kind: "name"; name: string }
  | { kind: "wildcard" }
  | { kind: "index"; index: number }
  | { kind: "slice"; start?: number; end?: number; step?: number }
  | { kind: "filter"; expr: Logical };

interface Segment {
  descendant: boolean;
  selectors: Selector[];
}

interface PathExpr {
  root: "$" | "@";
  segments: Segment[];
}

type CompareOp = "==" | "!=" | "<" | "<=" | ">" | ">=";

type Operand = { kind: "literal"; value: unknown } | { kind: "path"; path: PathExpr } | { kind: "length"; arg: Operand };

type Logical =
  | { kind: "or" | "and"; left: Logical; right: Logical }
  | { kind: "not"; expr: Logical }
  | { kind: "compare"; op: CompareOp; left: Operand; right: Operand }
  | { kind: "exists"; path: PathExpr };

type JqStep =
  | { kind: "field"; name: string }
  | { kind: "index"; index: number }
  | { kind: "slice"; start?: number; end?: number }
  | { kind: "iterate" };

type JqExpr =
  | { kind: "identity" | "recurse" | "keys" | "length" | "not" }
  | { kind: "path"; steps: JqStep[] }
  | { kind: "pipe"; left: JqExpr; right: JqExpr }
  | { kind: "select"; cond: JqCond }
  | { kind: "map"; expr: JqExpr }
  | { kind: "literal"; value: unknown };

type JqCond =
  | { kind: "or" | "and"; left: JqCond; right: JqCond }
  | { kind: "not"; cond: JqCond }
  | { kind: "compare"; op: CompareOp; left: JqExpr; right: JqExpr }
  | { kind: "truthy"; expr: JqExpr };

/* Lexing */

class QueryError extends Error {
  constructor(
    message: string,
    readonly at: number,
  ) {
    super(message);
  }
}

// Limits that keep the parser and the (recursive) evaluator far from the call stack's size: a query
// past them is refused with a message instead of overflowing the stack.
const MAX_NESTING = 100;
/** Segments of one JSONPath path, or steps of one jq path. */
const MAX_SEGMENTS = 100;
/** Pipes in one jq chain, or && / || / and / or operators in one condition. */
const MAX_CHAIN = 100;
/** Parts (segments, selectors, operators, terms) in the whole query. */
const MAX_PARTS = 500;

class Cursor {
  pos = 0;
  depth = 0;
  parts = 0;
  constructor(readonly src: string) {}
  peek(offset = 0): string {
    return this.src[this.pos + offset] ?? "";
  }
  eof(): boolean {
    return this.pos >= this.src.length;
  }
  ws(): void {
    while (!this.eof() && " \t\n\r".includes(this.peek())) this.pos++;
  }
  eat(s: string): boolean {
    if (!this.src.startsWith(s, this.pos)) return false;
    this.pos += s.length;
    return true;
  }
  /** A keyword not followed by a name character (`and`, not `android`). */
  eatWord(word: string): boolean {
    if (!this.src.startsWith(word, this.pos) || isNameChar(this.src[this.pos + word.length] ?? "")) return false;
    this.pos += word.length;
    return true;
  }
  expect(s: string): void {
    if (!this.eat(s)) throw this.fail(`Expected "${s}"`);
  }
  fail(message: string, at = this.pos): QueryError {
    return new QueryError(message, at);
  }
  unexpected(): QueryError {
    return this.eof() ? this.fail("Unexpected end of query") : this.fail(`Unexpected character "${this.peek()}"`);
  }
  enter(): void {
    if (++this.depth > MAX_NESTING) throw this.fail("Query nested too deeply");
  }
  leave(): void {
    this.depth--;
  }
  /** One more part of the query. */
  part(): void {
    if (++this.parts > MAX_PARTS) throw this.fail(`Query too complex (more than ${MAX_PARTS} parts)`);
  }
  /** The `n`th link of a chain of `what`, refused past `max`. */
  link(n: number, what: string, max = MAX_CHAIN): void {
    this.part();
    if (n > max) throw this.fail(`Too many ${what} (more than ${max})`);
  }
}

const isDigit = (ch: string) => ch >= "0" && ch <= "9";
const isNameFirst = (ch: string) =>
  (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || (ch !== "" && ch.charCodeAt(0) >= 0x80);
const isNameChar = (ch: string) => isNameFirst(ch) || isDigit(ch);
const isQuote = (ch: string) => ch === "'" || ch === '"';
const startsNumber = (c: Cursor) => isDigit(c.peek()) || (c.peek() === "-" && isDigit(c.peek(1)));

function readName(c: Cursor): string {
  const start = c.pos;
  if (!isNameFirst(c.peek())) throw c.eof() ? c.fail("Expected a name") : c.fail(`Expected a name, got "${c.peek()}"`);
  while (isNameChar(c.peek())) c.pos++;
  return c.src.slice(start, c.pos);
}

const ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", "/": "/", "\\": "\\", "'": "'", '"': '"' };
const HEX4 = /^[0-9a-fA-F]{4}$/;

function readString(c: Cursor): string {
  const start = c.pos;
  const quote = c.peek();
  c.pos++;
  let out = "";
  for (;;) {
    if (c.eof()) throw c.fail("Unterminated string", start);
    const ch = c.peek();
    if (ch === quote) {
      c.pos++;
      return out;
    }
    if (ch === "\\") {
      const esc = c.peek(1);
      if (esc === "u") {
        const hex = c.src.slice(c.pos + 2, c.pos + 6);
        if (!HEX4.test(hex)) throw c.fail("Invalid \\u escape");
        out += String.fromCharCode(Number.parseInt(hex, 16));
        c.pos += 6;
      } else if (esc in ESCAPES) {
        out += ESCAPES[esc];
        c.pos += 2;
      } else throw c.fail(esc ? `Invalid escape "\\${esc}"` : "Unterminated string", esc ? c.pos : start);
    } else {
      out += ch;
      c.pos++;
    }
  }
}

function readNumber(c: Cursor): number {
  const start = c.pos;
  c.eat("-");
  if (!isDigit(c.peek())) throw c.fail("Expected a number");
  while (isDigit(c.peek())) c.pos++;
  if (c.peek() === "." && isDigit(c.peek(1))) {
    c.pos++;
    while (isDigit(c.peek())) c.pos++;
  }
  if (c.peek() === "e" || c.peek() === "E") {
    const save = c.pos;
    c.pos++;
    if (c.peek() === "+" || c.peek() === "-") c.pos++;
    if (!isDigit(c.peek())) c.pos = save;
    else while (isDigit(c.peek())) c.pos++;
  }
  return Number(c.src.slice(start, c.pos));
}

function readInt(c: Cursor): number {
  const start = c.pos;
  c.eat("-");
  if (!isDigit(c.peek())) throw c.fail("Expected an integer");
  while (isDigit(c.peek())) c.pos++;
  const n = Number(c.src.slice(start, c.pos));
  if (!Number.isSafeInteger(n)) throw c.fail("Index out of range", start);
  return n;
}

function readOp(c: Cursor): CompareOp | null {
  for (const op of ["==", "!=", "<=", ">=", "<", ">"] as const) if (c.eat(op)) return op;
  if (c.peek() === "=") throw c.fail("Use == to compare");
  return null;
}

/* JSONPath parser */

function parseSegments(c: Cursor): Segment[] {
  const segments: Segment[] = [];
  for (;;) {
    const save = c.pos;
    c.ws();
    if (c.peek() === "." || c.peek() === "[") c.link(segments.length + 1, "path segments", MAX_SEGMENTS);
    if (c.eat("..")) {
      if (c.peek() === "[") segments.push({ descendant: true, selectors: parseBracket(c) });
      else if (c.eat("*")) segments.push({ descendant: true, selectors: [{ kind: "wildcard" }] });
      else segments.push({ descendant: true, selectors: [{ kind: "name", name: readName(c) }] });
    } else if (c.eat(".")) {
      if (c.eat("*")) segments.push({ descendant: false, selectors: [{ kind: "wildcard" }] });
      else segments.push({ descendant: false, selectors: [{ kind: "name", name: readName(c) }] });
    } else if (c.peek() === "[") segments.push({ descendant: false, selectors: parseBracket(c) });
    else {
      c.pos = save;
      return segments;
    }
  }
}

function parseBracket(c: Cursor): Selector[] {
  c.expect("[");
  const selectors: Selector[] = [];
  for (;;) {
    c.ws();
    selectors.push(parseSelector(c));
    c.ws();
    if (c.eat(",")) continue;
    if (c.eat("]")) return selectors;
    throw c.eof() ? c.fail('Expected "]"') : c.fail(`Expected "," or "]", got "${c.peek()}"`);
  }
}

function parseSelector(c: Cursor): Selector {
  c.part();
  const ch = c.peek();
  if (isQuote(ch)) return { kind: "name", name: readString(c) };
  if (c.eat("*")) return { kind: "wildcard" };
  if (c.eat("?")) return { kind: "filter", expr: parseOr(c) };
  if (isDigit(ch) || ch === "-" || ch === ":") return parseIndexOrSlice(c, true);
  throw c.eof() ? c.fail("Expected a selector") : c.fail(`Unexpected character "${ch}"`);
}

function parseIndexOrSlice(c: Cursor, withStep: boolean): Selector & { kind: "index" | "slice" } {
  const optionalInt = () => {
    c.ws();
    return isDigit(c.peek()) || c.peek() === "-" ? readInt(c) : undefined;
  };
  const start = c.peek() === ":" ? undefined : readInt(c);
  c.ws();
  if (!c.eat(":")) return { kind: "index", index: start! };
  const end = optionalInt();
  c.ws();
  const step = withStep && c.eat(":") ? optionalInt() : undefined;
  return { kind: "slice", start, end, step };
}

function parseOr(c: Cursor): Logical {
  let left = parseAnd(c);
  for (let n = 1; ; n++) {
    c.ws();
    if (!c.eat("||")) return left;
    c.link(n, "|| operators");
    left = { kind: "or", left, right: parseAnd(c) };
  }
}

function parseAnd(c: Cursor): Logical {
  let left = parseUnary(c);
  for (let n = 1; ; n++) {
    c.ws();
    if (!c.eat("&&")) return left;
    c.link(n, "&& operators");
    left = { kind: "and", left, right: parseUnary(c) };
  }
}

function parseUnary(c: Cursor): Logical {
  c.enter();
  c.part();
  c.ws();
  let out: Logical;
  if (c.peek() === "!" && c.peek(1) !== "=") {
    c.pos++;
    out = { kind: "not", expr: parseUnary(c) };
  } else if (c.eat("(")) {
    out = parseOr(c);
    c.ws();
    c.expect(")");
  } else {
    const left = parseOperand(c);
    c.ws();
    const opAt = c.pos;
    const op = readOp(c);
    if (op) out = { kind: "compare", op, left, right: parseOperand(c) };
    else if (left.kind === "path") out = { kind: "exists", path: left.path };
    else throw c.fail("Expected a comparison operator", opAt);
  }
  c.leave();
  return out;
}

function parseOperand(c: Cursor): Operand {
  c.ws();
  const ch = c.peek();
  if (ch === "@" || ch === "$") {
    c.pos++;
    return { kind: "path", path: { root: ch, segments: parseSegments(c) } };
  }
  if (isQuote(ch)) return { kind: "literal", value: readString(c) };
  if (startsNumber(c)) return { kind: "literal", value: readNumber(c) };
  if (isNameFirst(ch)) {
    const start = c.pos;
    const name = readName(c);
    if (name === "true" || name === "false") return { kind: "literal", value: name === "true" };
    if (name === "null") return { kind: "literal", value: null };
    if (name !== "length") throw c.fail(`Function "${name}" is not supported (only length())`, start);
    c.ws();
    c.expect("(");
    c.enter();
    const arg = parseOperand(c);
    c.leave();
    c.ws();
    c.expect(")");
    return { kind: "length", arg };
  }
  throw c.eof() ? c.fail("Expected a value") : c.fail(`Unexpected character "${ch}"`);
}

/* jq-lite parser */

function parsePipe(c: Cursor): JqExpr {
  let left = parseTerm(c);
  for (let n = 1; ; n++) {
    c.ws();
    if (c.peek() !== "|" || c.peek(1) === "|") return left;
    c.link(n, "pipes");
    c.pos++;
    left = { kind: "pipe", left, right: parseTerm(c) };
  }
}

const JQ_BUILTINS = new Set(["keys", "length", "not"]);

function parseTerm(c: Cursor): JqExpr {
  c.enter();
  c.part();
  c.ws();
  const ch = c.peek();
  let out: JqExpr;
  if (ch === ".") out = parsePathTerm(c);
  else if (c.eat("(")) {
    out = parsePipe(c);
    c.ws();
    c.expect(")");
  } else if (isQuote(ch)) out = { kind: "literal", value: readString(c) };
  else if (startsNumber(c)) out = { kind: "literal", value: readNumber(c) };
  else if (isNameFirst(ch)) {
    const start = c.pos;
    const name = readName(c);
    if (name === "select" || name === "map") {
      c.ws();
      c.expect("(");
      out = name === "select" ? { kind: "select", cond: parseCondOr(c) } : { kind: "map", expr: parsePipe(c) };
      c.ws();
      c.expect(")");
    } else if (JQ_BUILTINS.has(name)) out = { kind: name as "keys" | "length" | "not" };
    else if (name === "true" || name === "false") out = { kind: "literal", value: name === "true" };
    else if (name === "null") out = { kind: "literal", value: null };
    else throw c.fail(`Function "${name}" is not supported (only select, map, keys, length, not)`, start);
  } else throw c.eof() ? c.fail("Expected an expression") : c.fail(`Unexpected character "${ch}"`);
  c.leave();
  return out;
}

function parsePathTerm(c: Cursor): JqExpr {
  c.expect(".");
  if (c.eat(".")) return { kind: "recurse" };
  const steps: JqStep[] = [];
  const afterDot = () => {
    c.link(steps.length + 1, "path steps", MAX_SEGMENTS);
    if (isNameFirst(c.peek())) steps.push({ kind: "field", name: readName(c) });
    else if (isQuote(c.peek())) steps.push({ kind: "field", name: readString(c) });
    else if (c.peek() === "[") steps.push(parseJqBracket(c));
    else return false;
    return true;
  };
  if (!afterDot()) return { kind: "identity" };
  for (;;) {
    if (c.peek() === "." && (isNameFirst(c.peek(1)) || isQuote(c.peek(1)) || c.peek(1) === "[")) {
      c.pos++;
      afterDot();
    } else if (c.peek() === "[") {
      c.link(steps.length + 1, "path steps", MAX_SEGMENTS);
      steps.push(parseJqBracket(c));
    } else return { kind: "path", steps };
  }
}

function parseJqBracket(c: Cursor): JqStep {
  c.expect("[");
  c.ws();
  if (c.eat("]")) return { kind: "iterate" };
  let step: JqStep;
  if (isQuote(c.peek())) step = { kind: "field", name: readString(c) };
  else if (isDigit(c.peek()) || c.peek() === "-" || c.peek() === ":") {
    const sel = parseIndexOrSlice(c, false);
    step = sel.kind === "index" ? sel : { kind: "slice", start: sel.start, end: sel.end };
  } else throw c.eof() ? c.fail('Expected "]"') : c.fail(`Unexpected character "${c.peek()}"`);
  c.ws();
  c.expect("]");
  return step;
}

function parseCondOr(c: Cursor): JqCond {
  let left = parseCondAnd(c);
  for (let n = 1; ; n++) {
    c.ws();
    if (!c.eatWord("or") && !c.eat("||")) return left;
    c.link(n, "or operators");
    left = { kind: "or", left, right: parseCondAnd(c) };
  }
}

function parseCondAnd(c: Cursor): JqCond {
  let left = parseCondUnary(c);
  for (let n = 1; ; n++) {
    c.ws();
    if (!c.eatWord("and") && !c.eat("&&")) return left;
    c.link(n, "and operators");
    left = { kind: "and", left, right: parseCondUnary(c) };
  }
}

function parseCondUnary(c: Cursor): JqCond {
  c.enter();
  c.part();
  c.ws();
  let out: JqCond;
  if (c.eatWord("not") || (c.peek() === "!" && c.peek(1) !== "=" && c.eat("!"))) out = { kind: "not", cond: parseCondUnary(c) };
  else {
    let left: JqExpr;
    if (c.eat("(")) {
      const inner = parseCondOr(c);
      c.ws();
      c.expect(")");
      c.ws();
      // `(.tags | length) > 2`: a parenthesized value compared; `(.a or .b)`: a grouped condition.
      if (inner.kind !== "truthy" || !"=!<>".includes(c.peek()) || c.peek() === "") {
        c.leave();
        return inner;
      }
      left = inner.expr;
    } else left = parsePipe(c);
    c.ws();
    const op = readOp(c);
    out = op ? { kind: "compare", op, left, right: parsePipe(c) } : { kind: "truthy", expr: left };
  }
  c.leave();
  return out;
}

/* Evaluation */

const NOTHING: unique symbol = Symbol("nothing");
type Maybe = unknown | typeof NOTHING;

/** Node visits allowed per run: a query like `$..[?@..x]` is quadratic, so it stops instead of freezing the tab. */
const STEP_BUDGET = 5_000_000;
const BUDGET_SPENT = Symbol("budget");
let steps = 0;
const tick = () => {
  if (++steps > STEP_BUDGET) throw BUDGET_SPENT;
};

const MAX_DEPTH = 1000;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.hasOwn(o, k);

/** A child of a node: at its own path, or computed like its parent (a value inside a computed one has no path of its own). */
const child = (node: QueryHit, key: string | number, value: unknown): QueryHit =>
  node.computed ? { path: node.path, value, computed: true } : { path: childPath(node.path, key), value };

/** A value computed from a node, not located in the document. */
const computed = (node: QueryHit, value: unknown): QueryHit => ({ path: node.path, value, computed: true });

function* children(node: QueryHit): Generator<QueryHit> {
  const v = node.value;
  if (Array.isArray(v))
    for (let i = 0; i < v.length; i++) {
      tick();
      yield child(node, i, v[i]);
    }
  else if (isObject(v))
    for (const k of Object.keys(v)) {
      tick();
      yield child(node, k, v[k]);
    }
}

/** The node and every descendant, in document order (pre-order), at most MAX_DEPTH levels down. */
function* descendants(node: QueryHit): Generator<QueryHit> {
  yield node;
  const stack: Iterator<QueryHit>[] = [children(node)];
  while (stack.length) {
    const next = stack[stack.length - 1]!.next();
    if (next.done) {
      stack.pop();
      continue;
    }
    yield next.value;
    const v = next.value.value;
    if (stack.length < MAX_DEPTH && v !== null && typeof v === "object") stack.push(children(next.value));
  }
}

/** Indexes of an RFC 9535 slice, in selection order. */
function sliceIndexes(len: number, start: number | undefined, end: number | undefined, step = 1): number[] {
  const out: number[] = [];
  if (step === 0) return out;
  const norm = (i: number) => (i >= 0 ? i : len + i);
  const clamp = (i: number, lo: number, hi: number) => Math.min(Math.max(i, lo), hi);
  if (step > 0) {
    const lower = clamp(norm(start ?? 0), 0, len);
    const upper = clamp(norm(end ?? len), 0, len);
    for (let i = lower; i < upper; i += step) out.push(i);
  } else {
    const upper = clamp(norm(start ?? len - 1), -1, len - 1);
    const lower = clamp(norm(end ?? -len - 1), -1, len - 1);
    for (let i = upper; lower < i; i += step) out.push(i);
  }
  return out;
}

function* applySelector(sel: Selector, node: QueryHit, root: QueryHit): Generator<QueryHit> {
  const v = node.value;
  switch (sel.kind) {
    case "name":
      if (isObject(v) && hasOwn(v, sel.name)) yield { path: childPath(node.path, sel.name), value: v[sel.name] };
      return;
    case "wildcard":
      yield* children(node);
      return;
    case "index": {
      if (!Array.isArray(v)) return;
      const i = sel.index < 0 ? v.length + sel.index : sel.index;
      if (i >= 0 && i < v.length) yield { path: childPath(node.path, i), value: v[i] };
      return;
    }
    case "slice":
      if (!Array.isArray(v)) return;
      for (const i of sliceIndexes(v.length, sel.start, sel.end, sel.step)) {
        tick();
        yield { path: childPath(node.path, i), value: v[i] };
      }
      return;
    case "filter":
      for (const child of children(node)) if (test(sel.expr, child, root)) yield child;
      return;
  }
}

function* applySegment(seg: Segment, nodes: Iterable<QueryHit>, root: QueryHit): Generator<QueryHit> {
  for (const node of nodes)
    for (const target of seg.descendant ? descendants(node) : [node])
      for (const sel of seg.selectors) yield* applySelector(sel, target, root);
}

function evalPath(path: PathExpr, current: QueryHit, root: QueryHit): Iterable<QueryHit> {
  let nodes: Iterable<QueryHit> = [path.root === "$" ? root : current];
  for (const seg of path.segments) nodes = applySegment(seg, nodes, root);
  return nodes;
}

const first = (it: Iterable<QueryHit>): Maybe => {
  for (const n of it) return n.value;
  return NOTHING;
};

function sizeOf(v: Maybe): Maybe {
  if (typeof v === "string") return [...v].length;
  if (Array.isArray(v)) return v.length;
  if (isObject(v)) return Object.keys(v).length;
  return NOTHING;
}

function operandValue(op: Operand, current: QueryHit, root: QueryHit): Maybe {
  if (op.kind === "literal") return op.value;
  if (op.kind === "path") return first(evalPath(op.path, current, root));
  return sizeOf(operandValue(op.arg, current, root));
}

/** Structural equality of two JSON values, with an explicit stack: deep documents cannot overflow the call stack. */
function deepEqual(a: unknown, b: unknown): boolean {
  const stack: [unknown, unknown][] = [[a, b]];
  while (stack.length) {
    const [x, y] = stack.pop()!;
    if (x === y) continue;
    tick();
    if (Array.isArray(x)) {
      if (!Array.isArray(y) || x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) stack.push([x[i], y[i]]);
    } else if (isObject(x) && isObject(y)) {
      const keys = Object.keys(x);
      if (keys.length !== Object.keys(y).length) return false;
      for (const k of keys) {
        if (!hasOwn(y, k)) return false;
        stack.push([x[k], y[k]]);
      }
    } else return false;
  }
  return true;
}

/** RFC 9535 comparison: no coercion, `Nothing` equals only `Nothing`, order only between numbers or between strings. */
function compare(op: CompareOp, a: Maybe, b: Maybe): boolean {
  const eq = () => (a === NOTHING || b === NOTHING ? a === b : deepEqual(a, b));
  const lt = (x: Maybe, y: Maybe) =>
    (typeof x === "number" && typeof y === "number") || (typeof x === "string" && typeof y === "string") ? x < y : false;
  switch (op) {
    case "==":
      return eq();
    case "!=":
      return !eq();
    case "<":
      return lt(a, b);
    case "<=":
      return lt(a, b) || eq();
    case ">":
      return lt(b, a);
    case ">=":
      return lt(b, a) || eq();
  }
}

function test(e: Logical, current: QueryHit, root: QueryHit): boolean {
  switch (e.kind) {
    case "or":
      return test(e.left, current, root) || test(e.right, current, root);
    case "and":
      return test(e.left, current, root) && test(e.right, current, root);
    case "not":
      return !test(e.expr, current, root);
    case "exists":
      return first(evalPath(e.path, current, root)) !== NOTHING;
    case "compare":
      return compare(e.op, operandValue(e.left, current, root), operandValue(e.right, current, root));
  }
}

/* jq-lite evaluation */

function* applyStep(step: JqStep, nodes: Iterable<QueryHit>): Generator<QueryHit> {
  for (const node of nodes) {
    tick();
    const v = node.value;
    if (step.kind === "field") {
      // jq: a missing member, or any member of null, is null.
      if (isObject(v)) yield child(node, step.name, hasOwn(v, step.name) ? v[step.name] : null);
      else if (v === null) yield child(node, step.name, null);
    } else if (step.kind === "index") {
      if (!Array.isArray(v)) continue;
      const i = step.index < 0 ? v.length + step.index : step.index;
      if (i >= 0 && i < v.length) yield child(node, i, v[i]);
    } else if (step.kind === "slice") {
      if (Array.isArray(v))
        yield computed(
          node,
          sliceIndexes(v.length, step.start, step.end).map((i) => v[i]),
        );
    } else yield* children(node);
  }
}

const truthy = (v: unknown) => v !== null && v !== false;

/** Values an expression yields, up to a cap (conditions compare every pair, like jq's cartesian product). */
function valuesOf(e: JqExpr, node: QueryHit, cap = 1000): unknown[] {
  const out: unknown[] = [];
  for (const n of evalJq(e, node)) {
    out.push(n.value);
    if (out.length >= cap) break;
  }
  return out;
}

function holds(cond: JqCond, node: QueryHit): boolean {
  switch (cond.kind) {
    case "or":
      return holds(cond.left, node) || holds(cond.right, node);
    case "and":
      return holds(cond.left, node) && holds(cond.right, node);
    case "not":
      return !holds(cond.cond, node);
    case "truthy":
      return valuesOf(cond.expr, node).some(truthy);
    case "compare": {
      const left = valuesOf(cond.left, node);
      const right = valuesOf(cond.right, node);
      return left.some((a) => right.some((b) => compare(cond.op, a, b)));
    }
  }
}

function* evalJq(e: JqExpr, node: QueryHit): Generator<QueryHit> {
  const v = node.value;
  switch (e.kind) {
    case "identity":
      yield node;
      return;
    case "recurse":
      yield* descendants(node);
      return;
    case "path": {
      let nodes: Iterable<QueryHit> = [node];
      for (const step of e.steps) nodes = applyStep(step, nodes);
      yield* nodes;
      return;
    }
    case "pipe":
      for (const n of evalJq(e.left, node)) yield* evalJq(e.right, n);
      return;
    case "select":
      if (holds(e.cond, node)) yield node;
      return;
    case "map": {
      if (!Array.isArray(v) && !isObject(v)) return;
      const out: unknown[] = [];
      for (const child of children(node)) for (const r of evalJq(e.expr, child)) out.push(r.value);
      yield computed(node, out);
      return;
    }
    case "keys":
      if (isObject(v)) yield computed(node, Object.keys(v).sort());
      else if (Array.isArray(v))
        yield computed(
          node,
          v.map((_, i) => i),
        );
      return;
    case "length": {
      const size = v === null ? 0 : typeof v === "number" ? Math.abs(v) : sizeOf(v);
      if (size !== NOTHING) yield computed(node, size);
      return;
    }
    case "not":
      yield computed(node, !truthy(v));
      return;
    case "literal":
      yield computed(node, e.value);
      return;
  }
}
