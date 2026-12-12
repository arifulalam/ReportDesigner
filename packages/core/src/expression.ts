/**
 * Expression evaluator — Crystal-style formulas in a JS-compatible dialect.
 *
 * Field refs:   {Customer.Name}  or  CustomerName
 * Aggregates:   Sum(Amount), Count(), Avg(Price), Min(x), Max(x),
 *               RunningSum(Amount), DistinctCount(Region), PercentOf(Sum(x), "report")
 * Functions:    Upper(s), Format(v, mask), IIf(cond, a, b), IsNull(v, d),
 *               Round(v, n), Abs, Len, Left, Right, Mid, Trim, Concat,
 *               Year(d), Month(d), Day(d), Today(), Now(), FormatDate, FormatNumber
 * Operators:    + - * / % , comparisons, and/or/not, ?: ternary, == !=
 * Parameters:   {?ParamName} or Parameters.ParamName
 */

import { numberToWords } from './numwords.ts';
import { localeData, groupDigits, nativeDigits, currencySymbol, zoneOffset, type CultureSpec } from './culture.ts';

export interface EvalContext {
  row?: Record<string, unknown>;           // current detail row
  rows?: Record<string, unknown>[];        // current aggregate scope rows
  scopes?: Record<string, Record<string, unknown>[]>; // named scopes: group names + "report"
  parameters?: Record<string, unknown>;
  variables?: Record<string, unknown>;     // script-settable
  groupValues?: Record<string, unknown>;   // current group key values
  running?: Record<string, unknown>;       // running totals as of the current row
}

type Token =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'ident'; v: string }
  | { t: 'field'; v: string }
  | { t: 'param'; v: string }
  | { t: 'op'; v: string }
  | { t: 'lparen' } | { t: 'rparen' } | { t: 'comma' } | { t: 'dot' }
  | { t: 'q' } | { t: 'colon' };

const OPS = ['>=', '<=', '==', '!=', '&&', '||', '>', '<', '+', '-', '*', '/', '%', '!', '(', ')', ',', '.', '?', ':', '='];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '{') {
      const end = src.indexOf('}', i);
      if (end === -1) throw new Error('Unclosed {');
      const inner = src.slice(i + 1, end).trim();
      if (inner.startsWith('?')) out.push({ t: 'param', v: inner.slice(1).trim() });
      else out.push({ t: 'field', v: inner });
      i = end + 1; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') { s += src[j + 1]; j += 2; } else { s += src[j]; j++; }
      }
      out.push({ t: 'str', v: s }); i = j + 1; continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '>=' || two === '<=' || two === '==' || two === '!=' || two === '&&' || two === '||') {
      out.push({ t: 'op', v: two }); i += 2; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) {
      let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++;
      out.push({ t: 'num', v: parseFloat(src.slice(i, j)) }); i = j; continue;
    }
    if (/[A-Za-z_@$]/.test(c)) {
      let j = i; while (j < src.length && /[A-Za-z0-9_@$.]/.test(src[j])) j++;
      out.push({ t: 'ident', v: src.slice(i, j) }); i = j; continue;
    }
    if (c === '(') { out.push({ t: 'lparen' }); i++; continue; }
    if (c === ')') { out.push({ t: 'rparen' }); i++; continue; }
    if (c === ',') { out.push({ t: 'comma' }); i++; continue; }
    if (c === '.') { out.push({ t: 'dot' }); i++; continue; }
    if (c === '?') { out.push({ t: 'q' }); i++; continue; }
    if (c === ':') { out.push({ t: 'colon' }); i++; continue; }
    if ('+-*/%><=!'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error(`Unexpected char '${c}' in expression: ${src}`);
  }
  return out;
}

// Limits that keep a hostile or generated expression from exhausting the stack or memory (the Rust engine uses the same numbers)
export const MAX_EXPRESSION_LENGTH = 10_000;   // characters
const MAX_NESTING = 200;                       // parentheses, call arguments, chained unary operators and ?: levels
const MAX_AST_DEPTH = 512;                     // levels of the finished tree, long a+b+c… chains included
export const MAX_STRING_LENGTH = 10_000_000;   // characters a function may build

// Recursive descent parser → AST
type Ast =
  | { k: 'num' | 'str'; v: any }
  | { k: 'ident'; v: string }
  | { k: 'field'; v: string }
  | { k: 'param'; v: string }
  | { k: 'member'; obj: Ast; prop: string }
  | { k: 'call'; name: string; args: Ast[] }
  | { k: 'unary'; op: string; a: Ast }
  | { k: 'bin'; op: string; l: Ast; r: Ast }
  | { k: 'tern'; c: Ast; a: Ast; b: Ast };

function parse(toks: Token[]): Ast {
  let p = 0;
  let depth = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const nested = <T>(f: () => T): T => {
    if (++depth > MAX_NESTING) throw new Error(`Expression is nested too deeply (limit ${MAX_NESTING})`);
    try { return f(); } finally { depth--; }
  };

  function expr(): Ast { return ternary(); }

  function ternary(): Ast { return nested(ternaryInner); }
  function ternaryInner(): Ast {
    const c = or();
    if (peek()?.t === 'q') { next(); const a = ternary(); expect('colon'); const b = ternary(); return { k: 'tern', c, a, b }; }
    return c;
  }
  function or(): Ast {
    let l = and();
    while (peek()?.t === 'op' && (peek() as any).v === '||') { next(); l = { k: 'bin', op: '||', l, r: and() }; }
    // word 'or'
    while (peek()?.t === 'ident' && (peek() as any).v.toLowerCase() === 'or') { next(); l = { k: 'bin', op: '||', l, r: and() }; }
    return l;
  }
  function and(): Ast {
    let l = eq();
    while (peek()?.t === 'op' && (peek() as any).v === '&&') { next(); l = { k: 'bin', op: '&&', l, r: eq() }; }
    while (peek()?.t === 'ident' && (peek() as any).v.toLowerCase() === 'and') { next(); l = { k: 'bin', op: '&&', l, r: eq() }; }
    return l;
  }
  function eq(): Ast {
    let l = rel();
    while (peek()?.t === 'op' && ['==', '!=', '='].includes((peek() as any).v)) {
      const op = (next() as any).v; l = { k: 'bin', op: op === '=' ? '==' : op, l, r: rel() };
    }
    return l;
  }
  function rel(): Ast {
    let l = add();
    while (peek()?.t === 'op' && ['>', '<', '>=', '<='].includes((peek() as any).v)) {
      const op = (next() as any).v; l = { k: 'bin', op, l, r: add() };
    }
    return l;
  }
  function add(): Ast {
    let l = mul();
    while (peek()?.t === 'op' && ['+', '-'].includes((peek() as any).v)) {
      const op = (next() as any).v; l = { k: 'bin', op, l, r: mul() };
    }
    return l;
  }
  function mul(): Ast {
    let l = unary();
    while (peek()?.t === 'op' && ['*', '/', '%'].includes((peek() as any).v)) {
      const op = (next() as any).v; l = { k: 'bin', op, l, r: unary() };
    }
    return l;
  }
  function unary(): Ast { return nested(unaryInner); }
  function unaryInner(): Ast {
    const pk = peek();
    if (pk?.t === 'op' && (pk.v === '-' || pk.v === '!')) { next(); return { k: 'unary', op: pk.v, a: unary() }; }
    if (pk?.t === 'ident' && pk.v.toLowerCase() === 'not') { next(); return { k: 'unary', op: '!', a: unary() }; }
    return member();
  }
  function member(): Ast {
    let l = primary();
    while (peek()?.t === 'dot') {
      next();
      const m = next();
      if (m?.t !== 'ident') throw new Error('Expected property after .');
      l = { k: 'member', obj: l, prop: m.v };
    }
    return l;
  }
  function primary(): Ast {
    const t = next();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.t === 'num' || t.t === 'str') return { k: t.t, v: t.v };
    if (t.t === 'field') return { k: 'field', v: t.v };
    if (t.t === 'param') return { k: 'param', v: t.v };
    if (t.t === 'lparen') { const e = expr(); expect('rparen'); return e; }
    if (t.t === 'ident') {
      if (peek()?.t === 'lparen') {
        next();
        const args: Ast[] = [];
        if (peek()?.t !== 'rparen') {
          args.push(expr());
          while (peek()?.t === 'comma') { next(); args.push(expr()); }
        }
        expect('rparen');
        return { k: 'call', name: t.v, args };
      }
      const low = t.v.toLowerCase();
      if (low === 'true') return { k: 'num', v: 1 };
      if (low === 'false') return { k: 'num', v: 0 };
      if (low === 'null') return { k: 'str', v: null };
      return { k: 'ident', v: t.v };
    }
    throw new Error(`Unexpected token ${JSON.stringify(t)}`);
  }
  function expect(t: Token['t']) {
    const x = next();
    if (x?.t !== t) throw new Error(`Expected ${t}, got ${JSON.stringify(x)}`);
  }

  const result = expr();
  if (p < toks.length) throw new Error(`Trailing tokens in expression`);
  if (astDepth(result) > MAX_AST_DEPTH) throw new Error(`Expression is too complex (limit ${MAX_AST_DEPTH} levels)`);
  return result;
}

function astDepth(root: Ast): number {
  let max = 0;
  const stack: [Ast, number][] = [[root, 1]];
  while (stack.length) {
    const [a, d] = stack.pop()!;
    if (d > max) max = d;
    switch (a.k) {
      case 'member': stack.push([a.obj, d + 1]); break;
      case 'call': for (const x of a.args) stack.push([x, d + 1]); break;
      case 'unary': stack.push([a.a, d + 1]); break;
      case 'bin': stack.push([a.l, d + 1], [a.r, d + 1]); break;
      case 'tern': stack.push([a.c, d + 1], [a.a, d + 1], [a.b, d + 1]); break;
    }
  }
  return max;
}

// ---------- runtime ----------

function getPath(obj: any, path: string): any {
  if (obj == null) return undefined;
  return path.split('.').reduce((o: any, k) => (o == null ? undefined : o[k]), obj);
}

function isFieldExpr(name: string) {
  // bare identifier that's not a keyword/function → treat as field of current row
  return true;
}

const AGGREGATES = new Set(['sum', 'avg', 'average', 'count', 'min', 'max',
  'runningsum', 'runningavg', 'runningcount', 'distinctcount', 'stdev',
  'variance', 'median', 'percentof', 'nthlargest', 'nthsmallest',
  'weightedavg', 'countif', 'sumif']);

function numbers(rows: Record<string, unknown>[], field: string): number[] {
  return rows.map(r => Number(getPath(r, field))).filter(n => !isNaN(n));
}

function evalAst(ast: Ast, ctx: EvalContext): any {
  switch (ast.k) {
    case 'num': case 'str': return ast.v;
    case 'field': {
      const v = getPath(ctx.row, ast.v);
      if (v === undefined && ctx.row) {
        // try case-insensitive
        const keys = Object.keys(ctx.row);
        const k = keys.find(k => k.toLowerCase() === ast.v.toLowerCase());
        return k ? getPath(ctx.row, k) : undefined;
      }
      return v;
    }
    case 'param': return ctx.parameters?.[ast.v];
    case 'ident': {
      const name = ast.v;
      // tokenizer folds dotted names into one ident ('Groups.Region');
      // split and resolve namespace heads before falling back to field paths
      if (name.includes('.')) {
        const [head, ...rest] = name.split('.');
        const tail = rest.join('.');
        if (head === 'Parameters') return getPath(ctx.parameters, tail);
        if (head === 'Variables') return getPath(ctx.variables, tail);
        if (head === 'Groups') return getPath(ctx.groupValues, tail);
        return getPath(ctx.row, name)
          ?? getPath(ctx.row, name.toLowerCase())
          ?? getPath(ctx.row, name[0].toLowerCase() + name.slice(1));
      }
      // namespaces
      if (name === 'Parameters') return ctx.parameters;
      if (name === 'Variables') return ctx.variables;
      if (name === 'Groups') return ctx.groupValues;
      // else treat as field on current row
      return getPath(ctx.row, name) ?? getPath(ctx.row, name.toLowerCase()) ?? getPath(ctx.row, name[0].toLowerCase() + name.slice(1));
    }
    case 'member': {
      const obj = evalAst(ast.obj, ctx);
      if (obj && typeof obj === 'object') return obj[ast.prop];
      return undefined;
    }
    case 'unary': {
      const a = evalAst(ast.a, ctx);
      return ast.op === '-' ? -Number(a) : !truthy(a);
    }
    case 'bin': {
      if (ast.op === '&&') return truthy(evalAst(ast.l, ctx)) ? truthy(evalAst(ast.r, ctx)) : false;
      if (ast.op === '||') return truthy(evalAst(ast.l, ctx)) ? true : truthy(evalAst(ast.r, ctx));
      const l = evalAst(ast.l, ctx), r = evalAst(ast.r, ctx);
      switch (ast.op) {
        case '+':
          if (typeof l === 'string' || typeof r === 'string') return str(l ?? '') + str(r ?? '');
          return Number(l) + Number(r);
        case '-': return Number(l) - Number(r);
        case '*': return Number(l) * Number(r);
        case '/': return Number(l) / Number(r);
        case '%': return Number(l) % Number(r);
        case '==': return l === r || (l != null && r != null && str(l) === str(r));
        case '!=': return !(l === r || (l != null && r != null && str(l) === str(r)));
        case '>': return l > r;
        case '<': return l < r;
        case '>=': return l >= r;
        case '<=': return l <= r;
      }
      return undefined;
    }
    case 'tern': return truthy(evalAst(ast.c, ctx)) ? evalAst(ast.a, ctx) : evalAst(ast.b, ctx);
    case 'call': return call(ast.name, ast.args, ctx);
  }
}

function truthy(v: any): boolean {
  return v !== false && v != null && v !== 0 && v !== '';
}

function call(name: string, args: Ast[], ctx: EvalContext): any {
  const low = name.toLowerCase();

  // Aggregates evaluate over the current scope rows
  if (AGGREGATES.has(low)) {
    const rows = ctx.rows ?? [];
    switch (low) {
      case 'sum': return nums(args[0], ctx).reduce((a, b) => a + b, 0);
      case 'runningavg': {
        const n = nums(args[0], { ...ctx, rows: runningRows(ctx) }); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0;
      }
      case 'avg': case 'average': {
        const n = nums(args[0], ctx); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0;
      }
      case 'count': {
        if (args.length === 0) return rows.length;
        return rows.filter(r => getPath(r, fieldName(args[0])) != null).length;
      }
      case 'distinctcount': {
        const f = fieldName(args[0]);
        return new Set(rows.map(r => getPath(r, f))).size;
      }
      case 'min': { const n = nums(args[0], ctx); return n.length ? Math.min(...n) : null; }
      case 'max': { const n = nums(args[0], ctx); return n.length ? Math.max(...n) : null; }
      case 'runningsum': return nums(args[0], { ...ctx, rows: runningRows(ctx) }).reduce((a, b) => a + b, 0);
      case 'runningcount': return runningRows(ctx).length;
      case 'stdev': {
        const n = nums(args[0], ctx); if (!n.length) return 0;
        const m = n.reduce((a, b) => a + b, 0) / n.length;
        return Math.sqrt(n.reduce((a, b) => a + (b - m) ** 2, 0) / n.length);
      }
      case 'variance': {
        const n = nums(args[0], ctx); if (!n.length) return 0;
        const m = n.reduce((a, b) => a + b, 0) / n.length;
        return n.reduce((a, b) => a + (b - m) ** 2, 0) / n.length;
      }
      case 'median': {
        const n = nums(args[0], ctx).sort((a, b) => a - b); if (!n.length) return null;
        const mid = n.length >> 1; return n.length % 2 ? n[mid] : (n[mid - 1] + n[mid]) / 2;
      }
      case 'sumif': case 'countif': {
        const cond = args[0];
        const matching = rows.filter(r => truthy(evalAst(cond, { ...ctx, row: r })));
        if (low === 'countif') return matching.length;
        const f = fieldName(args[1]);
        return matching.map(r => Number(getPath(r, f)) || 0).reduce((a, b) => a + b, 0);
      }
      case 'percentof': {
        const part = evalAst(args[0], ctx);
        const scopeName = (args.length > 1 ? evalAst(args[1], ctx) : undefined) ?? 'report';
        const scopeRows = ctx.scopes?.[scopeName] ?? ctx.rows ?? [];
        const inner = evalAst(args[0], { ...ctx, rows: scopeRows }); // same aggregate over the wider scope
        return inner ? (Number(part) / Number(inner)) * 100 : 0;
      }
      case 'nthlargest': case 'nthsmallest': {
        const n = nums(args[1], ctx).sort((a, b) => a - b);
        const k = Number(evalAst(args[0], ctx)) - 1;
        return low === 'nthlargest' ? n[n.length - 1 - k] : n[k];
      }
      case 'weightedavg': {
        const v = nums(args[0], ctx), w = nums(args[1], ctx);
        const den = w.reduce((a, b) => a + b, 0);
        return den ? v.reduce((a, b, i) => a + b * w[i], 0) / den : 0;
      }
    }
  }

  // missing trailing arguments read as undefined (so Round(x), FormatDate(d) use their defaults)
  const a = (i: number): any => (i < args.length ? evalAst(args[i], ctx) : undefined);
  switch (low) {
    case 'iif': case 'if': return truthy(a(0)) ? a(1) : a(2);
    case 'isnull': case 'coalesce': case 'nvl': {
      for (let i = 0; i < args.length; i++) { const v = a(i); if (v != null) return v; }
      return null;
    }
    case 'upper': return str(a(0) ?? '').toUpperCase();
    case 'lower': return str(a(0) ?? '').toLowerCase();
    case 'trim': return str(a(0) ?? '').trim();
    case 'len': case 'length': return str(a(0) ?? '').length;
    case 'left': return str(a(0) ?? '').slice(0, Number(a(1)));
    case 'right': return str(a(0) ?? '').slice(-Number(a(1)));
    case 'mid': case 'substring': {
      const s = str(a(0) ?? ''), st = Number(a(1)) - 1;
      return args.length > 2 ? s.substring(st, st + Number(a(2))) : s.substring(st); // Mid(s, start) = rest of s
    }
    case 'concat': return args.map(x => str(evalAst(x, ctx) ?? '')).join('');
    case 'replace': {
      const parts = str(a(0) ?? '').split(str(a(1)));
      const to = str(a(2));
      const total = parts.reduce((n, x) => n + x.length, 0) + (parts.length - 1) * to.length;
      if (total > MAX_STRING_LENGTH) throw new Error(`String result is too long (limit ${MAX_STRING_LENGTH} characters)`);
      return parts.join(to);
    }
    case 'round': { const d = Math.trunc(Number(a(1) ?? 0)); const x = Number(a(0)); if (d < 0) { const p = pow10(-d); return Math.round(x / p) * p; } const m = pow10(d); return Math.round(x * m) / m; }
    case 'numbertowords': return numberToWords(Number(a(0)), args.length > 1 ? str(a(1) ?? 'en') : undefined, args.length > 2 && a(2) != null ? str(a(2)) : undefined, args.length > 3 && a(3) != null ? str(a(3)) : undefined);
    case 'floor': return Math.floor(Number(a(0)));
    case 'ceil': case 'ceiling': return Math.ceil(Number(a(0)));
    case 'abs': return Math.abs(Number(a(0)));
    case 'min2': case 'least': return Math.min(...args.map(x => Number(evalAst(x, ctx))));
    case 'max2': case 'greatest': return Math.max(...args.map(x => Number(evalAst(x, ctx))));
    // Dates are timezone-naive civil values: every date function works in UTC, so output
    // never depends on the machine's timezone. Hosts convert to the report's zone first.
    case 'year': return toDate(a(0)).getUTCFullYear();
    case 'month': return toDate(a(0)).getUTCMonth() + 1;
    case 'day': return toDate(a(0)).getUTCDate();
    case 'hour': return toDate(a(0)).getUTCHours();
    case 'minute': return toDate(a(0)).getUTCMinutes();
    case 'today': { const d = clock(ctx); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); }
    case 'now': return clock(ctx);
    // DateAdd(unit, n, date) — same argument order as DateDiff(unit, d1, d2) and Crystal/VB
    case 'dateadd': { const u = str(a(0)).toLowerCase(); const n = Number(a(1)); const d = toDate(a(2));
      if (u.startsWith('d')) d.setUTCDate(d.getUTCDate() + n);
      else if (u.startsWith('m') && !u.startsWith('mi')) d.setUTCMonth(d.getUTCMonth() + n);
      else if (u.startsWith('y')) d.setUTCFullYear(d.getUTCFullYear() + n);
      else if (u.startsWith('h')) d.setUTCHours(d.getUTCHours() + n);
      else if (u.startsWith('mi')) d.setUTCMinutes(d.getUTCMinutes() + n);
      return d;
    }
    case 'datediff': { const u = str(a(0)).toLowerCase(); const d1 = toDate(a(1)).getTime(), d2 = toDate(a(2)).getTime(); const ms = d2 - d1;
      if (u.startsWith('d')) return Math.floor(ms / 86400000);
      if (u.startsWith('h')) return Math.floor(ms / 3600000);
      if (u.startsWith('m')) return Math.floor(ms / 60000);
      return Math.floor(ms / 1000);
    }
    case 'runningtotal': return ctx.running?.[str(a(0))] ?? 0;
    case 'formatdate': return formatDate(a(0), str(a(1) ?? 'yyyy-MM-dd'), withLocale(cultureOf(ctx), a(2)));
    case 'formatnumber': case 'format': return formatNumber(a(0), str(a(1) ?? '#,##0.##'), '', withLocale(cultureOf(ctx), a(2)));
    case 'formatcurrency': {
      const cu = withLocale(cultureOf(ctx), a(3));
      const given = a(2);
      const sym = given !== undefined && given !== null ? currencySymbol(str(given)) : cu?.currency ? currencySymbol(cu.currency) : '$';
      return formatNumber(a(0), str(a(1) ?? '#,##0.00'), sym, cu);
    }
    case 'totimezone': {
      const d = toDate(a(0));
      const off = isNaN(d.getTime()) ? undefined : zoneOffset(str(a(1) ?? ''), d.getTime());
      return off === undefined ? new Date(NaN) : new Date(d.getTime() + off * 60000);
    }
    case 'tonumber': return Number(a(0));
    case 'tostring': case 'text': {
      const v = a(0); if (v == null) return '';
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return str(v);
    }
    case 'contains': return str(a(0) ?? '').includes(str(a(1) ?? ''));
    case 'startswith': return str(a(0) ?? '').startsWith(str(a(1) ?? ''));
    case 'endswith': return str(a(0) ?? '').endsWith(str(a(1) ?? ''));
    case 'in': { const v = a(0); for (let i = 1; i < args.length; i++) if (v === a(i)) return true; return false; }
    case 'pagenum': return ctx.variables?.__pageNum ?? 1;
    case 'totalpages': return ctx.variables?.__totalPages ?? 1;
    case 'reportname': return ctx.variables?.__reportName ?? '';
    case 'newid': return crypto.randomUUID?.() ?? Math.random().toString(36).slice(2);
    // script hooks (onReportStart/onReportEnd/onDetailFormat) read/write a mutable bag shared by every
    // context built from the same report (or subreport) render; SetVar returns its value so calls can be
    // chained, GetVar falls back to its second argument (or null) when the name hasn't been set yet
    case 'setvar': {
      const varName = str(a(0) ?? '');
      const value = a(1);
      if (!ctx.variables) ctx.variables = {};
      ctx.variables[varName] = value;
      return value;
    }
    case 'getvar': return ctx.variables?.[str(a(0) ?? '')] ?? (args.length > 1 ? a(1) : null);
  }
  throw new Error(`Unknown function '${name}'`);
}

/** the scope's rows up to and including the current row (the whole scope outside a detail row) */
function runningRows(ctx: EvalContext): Record<string, unknown>[] {
  const rows = ctx.rows ?? [];
  const i = ctx.row ? rows.indexOf(ctx.row) : -1;
  return i < 0 ? rows : rows.slice(0, i + 1);
}

function nums(arg: Ast, ctx: EvalContext): number[] {
  const f = fieldName(arg);
  const rows = ctx.rows ?? [];
  return rows.map(r => Number(getPath(r, f))).filter(n => !isNaN(n));
}

function fieldName(ast: Ast | undefined): string {
  if (ast && (ast.k === 'field' || ast.k === 'ident')) return ast.v;
  throw new Error('Expected field reference');
}

/**
 * Bucket a group key into its interval (GroupDef.interval): a date goes to the start of its period (a Date,
 * UTC), a number to the lower bound of its range, text to its first characters upper-cased. Values that do not
 * fit the interval (null, unparseable) are returned unchanged and form their own groups.
 */
export function bucketValue(v: any, iv: { unit?: string; size?: number; chars?: number }): any {
  if (iv.unit) {
    const d = toDate(v);
    const t = d.getTime();
    if (Number.isNaN(t)) return v;
    const day = Math.floor(t / 86400000);
    const mk = (y: number, mo: number, dd: number) => { const x = new Date(0); x.setUTCFullYear(y, mo, dd); return x; };
    switch (iv.unit) {
      case 'hour': return new Date(Math.floor(t / 3600000) * 3600000);
      case 'day': return new Date(day * 86400000);
      case 'week': return new Date((day - ((day + 3) % 7 + 7) % 7) * 86400000);
      case 'month': return mk(d.getUTCFullYear(), d.getUTCMonth(), 1);
      case 'quarter': return mk(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1);
      case 'year': return mk(d.getUTCFullYear(), 0, 1);
      default: return v;
    }
  }
  if (iv.size && iv.size > 0) {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    return Number.isFinite(n) ? Math.floor(n / iv.size) * iv.size : v;
  }
  if (iv.chars && iv.chars > 0) {
    if (v === null || v === undefined) return v;
    return Array.from(String(v)).slice(0, iv.chars).join('').toUpperCase();
  }
  return v;
}

export function formatDate(v: any, mask: string, culture?: CultureSpec): string {
  const d = toDate(v);
  if (isNaN(d.getTime())) return str(v ?? '');
  const ld = culture ? localeData(culture.locale) : undefined;
  const en = localeData('en');
  const L = ld ?? en;
  const pad = (n: number, l = 2) => str(n).padStart(l, '0');
  const H = d.getUTCHours();
  let out = '';
  for (let i = 0; i < mask.length;) {
    const c = mask[i];
    if (c === "'") {                       // 'quoted text' is copied as is
      const j = mask.indexOf("'", i + 1);
      out += j < 0 ? mask.slice(i + 1) : mask.slice(i + 1, j);
      i = j < 0 ? mask.length : j + 1;
      continue;
    }
    let n = 1;
    while (mask[i + n] === c) n++;
    let text: string | undefined;
    let take = 0;
    switch (c) {
      case 'y': if (n >= 4) { text = str(d.getUTCFullYear()); take = 4; } else if (n >= 2) { text = str(d.getUTCFullYear()).slice(2); take = 2; } break;
      case 'M': take = Math.min(n, 4); text = take === 4 ? L.months[d.getUTCMonth()] : take === 3 ? L.monthsShort[d.getUTCMonth()] : take === 2 ? pad(d.getUTCMonth() + 1) : str(d.getUTCMonth() + 1); break;
      case 'd': take = Math.min(n, 4); text = take === 4 ? L.days[d.getUTCDay()] : take === 3 ? L.daysShort[d.getUTCDay()] : take === 2 ? pad(d.getUTCDate()) : str(d.getUTCDate()); break;
      case 'H': if (n >= 2) { text = pad(H); take = 2; } break;
      case 'h': take = Math.min(n, 2); text = take === 2 ? pad(H % 12 || 12) : str(H % 12 || 12); break;
      case 'm': if (n >= 2) { text = pad(d.getUTCMinutes()); take = 2; } break;
      case 's': if (n >= 2) { text = pad(d.getUTCSeconds()); take = 2; } break;
      case 't': if (n >= 2) { text = H < 12 ? L.am : L.pm; take = 2; } break;
    }
    if (text === undefined) { out += c; i += 1; } else { out += text; i += take; }
  }
  return ld ? nativeDigits(out, ld) : out;
}

export function formatNumber(v: any, mask = '#,##0.##', currency = '', culture?: CultureSpec): string {
  const n = Number(v);
  if (isNaN(n)) return str(v ?? '');
  const dec = (mask.split('.')[1] ?? '').length;
  const grouped = mask.includes(',');
  let [int, frac] = Math.abs(n).toFixed(dec).split('.');
  if (!culture) {
    if (grouped) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + currency + int + (frac ? '.' + frac : '');
  }
  const ld = localeData(culture.locale);
  if (grouped) int = groupDigits(int, ld);
  const body = nativeDigits(int + (frac ? ld.decimal + frac : ''), ld);
  const cur = ld.currencySuffix && currency ? '' : currency;
  return (n < 0 ? '-' : '') + cur + body + (ld.currencySuffix && currency ? '\u00a0' + currency : '');
}

/**
 * String conversion contract: like JS String() except a Date is always its ISO-8601 UTC
 * form (or "Invalid Date"), so output never depends on the machine's timezone or locale.
 */
export function str(v: any): string {
  if (v instanceof Date) return isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
  return globalThis.String(v);
}

const ISO_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * Date conversion contract (identical in every implementation):
 *  - Date -> copy; finite number -> milliseconds since the epoch (UTC);
 *  - string -> strict ISO-8601 only: YYYY, YYYY-MM, YYYY-MM-DD, optionally followed by
 *    'T' or a space and HH:mm[:ss[.fraction]], optionally followed by Z or +/-HH:MM (an offset is only allowed after a time).
 *    No offset means UTC (never local time). Anything else, or an impossible date
 *    such as 2026-02-30, is Invalid Date;
 *  - null, undefined, booleans, arrays and objects -> Invalid Date.
 */
function toDate(v: any): Date {
  if (v instanceof Date) return new Date(v.getTime());
  if (typeof v === 'number') return new Date(v);
  if (typeof v !== 'string') return new Date(NaN);
  const m = ISO_RE.exec(v.trim());
  if (!m) return new Date(NaN);
  const y = +m[1], mo = m[2] ? +m[2] : 1, d = m[3] ? +m[3] : 1;
  const hh = m[4] ? +m[4] : 0, mi = m[5] ? +m[5] : 0, ss = m[6] ? +m[6] : 0;
  const ms = m[7] ? parseInt(m[7].padEnd(3, '0').slice(0, 3), 10) : 0;
  if (mo < 1 || mo > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) return new Date(NaN);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d > dim) return new Date(NaN);
  const x = new Date(0);
  x.setUTCFullYear(y, mo - 1, d); // not Date.UTC: that maps years 0..99 to 1900..1999
  x.setUTCHours(hh, mi, ss, ms);
  let t = x.getTime();
  if (m[8] && m[8] !== 'Z') {
    const sign = m[8][0] === '-' ? -1 : 1, oh = +m[8].slice(1, 3), om = +m[8].slice(4, 6);
    if (oh > 23 || om > 59) return new Date(NaN);
    t -= sign * (oh * 60 + om) * 60000;
  }
  return new Date(t);
}

/** exact 10^d for an integer d (a decimal literal is correctly rounded: 1e23, 1e309 = Infinity); NaN otherwise */
function pow10(d: number): number {
  return Number.isInteger(d) ? Number('1e' + d) : NaN;
}

/** injected clock (RenderOptions.now) or the system clock */
function clock(ctx: EvalContext): Date {
  const n = ctx.variables?.__now;
  const t = n instanceof Date ? new Date(n.getTime()) : new Date();
  const zone = cultureOf(ctx)?.timeZone;
  const off = zone ? zoneOffset(zone, t.getTime()) : undefined;
  return off === undefined ? t : new Date(t.getTime() + off * 60000);   // a civil value in the report's zone, like every date here
}

/** the report's culture (report.culture), if it has one */
export function cultureOf(ctx: EvalContext): CultureSpec | undefined {
  const c = ctx.variables?.__culture;
  return c && typeof c === 'object' ? (c as CultureSpec) : undefined;
}

/** an explicit locale argument (FormatDate(d, mask, 'bn')) overrides the report's culture for that call */
function withLocale(c: CultureSpec | undefined, locale: unknown): CultureSpec | undefined {
  return locale === undefined || locale === null ? c : { ...c, locale: str(locale) };
}

const cache = new Map<string, Ast>();

export function evaluate(src: string, ctx: EvalContext): any {
  if (src == null || src === '') return undefined;
  let ast = cache.get(src);
  if (!ast) {
    if (src.length > MAX_EXPRESSION_LENGTH) throw new Error(`Expression is too long (limit ${MAX_EXPRESSION_LENGTH} characters)`);
    ast = parse(tokenize(src));
    cache.set(src, ast);
  }
  return evalAst(ast, ctx);
}

/** script hooks may run more than one statement; keep that bounded even though each statement is already capped */
export const MAX_SCRIPT_STATEMENTS = 50;

/** splits on top-level `;` (depth 0), leaving `;` inside `'...'`/`"..."` strings, `(...)` calls and `{Field}` refs alone */
function splitStatements(src: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "'" || c === '"') {
      let j = i + 1, s = c;
      while (j < src.length && src[j] !== c) { s += src[j] === '\\' ? src[j] + (src[j + 1] ?? '') : src[j]; j += src[j] === '\\' ? 2 : 1; }
      s += src[j] ?? '';
      cur += s; i = j + 1; continue;
    }
    if (c === '(' || c === '{') { depth++; cur += c; i++; continue; }
    if (c === ')' || c === '}') { depth--; cur += c; i++; continue; }
    if (c === ';' && depth <= 0) { out.push(cur); cur = ''; i++; continue; }
    cur += c; i++;
  }
  out.push(cur);
  return out.map(s => s.trim()).filter(s => s.length > 0);
}

/**
 * Runs a script hook (`report.scripts.onReportStart/onReportEnd/onDetailFormat`): one or more `;`-separated
 * statements from the same sandboxed expression language `evaluate()` uses, run in order against `ctx` for their
 * side effects (typically `SetVar`); returns the last statement's value. A hook that only reads (no `SetVar`) is
 * legal but pointless — nothing in the host observes its return value.
 */
export function runScript(src: string | undefined, ctx: EvalContext): any {
  if (!src) return undefined;
  const statements = splitStatements(src);
  if (statements.length > MAX_SCRIPT_STATEMENTS) throw new Error(`Script has too many statements (limit ${MAX_SCRIPT_STATEMENTS})`);
  let result: any;
  for (const s of statements) result = evaluate(s, ctx);
  return result;
}

/** interpolate {Expr} inside a text literal */
/**
 * A link target a report may emit: http, https, mailto and tel, or a relative / `#bookmark` target. Anything else (javascript:, data:,
 * vbscript:, file: …) is dropped, so a data value or report definition cannot plant a script URL in the HTML or PDF.
 * Control characters and spaces are ignored when the scheme is read, as browsers do ("java\tscript:").
 */
export function safeLink(url: string): string {
  const u = url.trim();
  let probe = '';
  for (const ch of u) { const c = ch.codePointAt(0)!; if (c > 0x20 && c !== 0x7f && !(c >= 0x200b && c <= 0x200f) && c !== 0xfeff) probe += ch; }
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(probe);
  if (m && !['http', 'https', 'mailto', 'tel'].includes(m[1]!.toLowerCase())) return '';
  return u;
}

/** percent-encode a query component (everything except unreserved characters) */
export function queryEncode(s: string): string {
  let out = '';
  for (const ch of s) {
    if (/[A-Za-z0-9\-_.~]/.test(ch)) { out += ch; continue; }
    for (const b of new TextEncoder().encode(ch)) out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/** the URL of a drill-through: `base` with {report} substituted, then the parameters as a sorted query string */
export function drillHref(d: { report: string; parameters?: Record<string, string>; base?: string }, ctx: EvalContext): string {
  const base = interpolate((d.base ?? '?report={report}').split('{report}').join(queryEncode(d.report)), ctx);
  const q = Object.keys(d.parameters ?? {}).sort().map((k) => `${queryEncode(k)}=${queryEncode(interpolate(d.parameters![k]!, ctx))}`).join('&');
  return q ? base + (base.includes('?') ? '&' : '?') + q : base;
}

/** the checked link target of an item (`link`, else `drill`), or '' */
export function itemLink(item: { link?: string; drill?: { report: string; parameters?: Record<string, string>; base?: string } }, ctx: EvalContext): string {
  if (item.link) return safeLink(interpolate(item.link, ctx));
  return item.drill ? safeLink(drillHref(item.drill, ctx)) : '';
}

/** make a link target safe for a PDF URI string: spaces, control and non-ASCII characters become %XX (UTF-8) */
export function uriEncode(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c > 32 && c < 127) { out += ch; continue; }
    for (const b of new TextEncoder().encode(ch)) out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function interpolate(text: string, ctx: EvalContext): string {
  return text.replace(/\{([^{}]+)\}/g, (_, inner) => {
    let src = inner.trim();
    // allow ?ParamName shorthand inside expressions
    src = src.replace(/\?([A-Za-z_]\w*)/g, '{?$1}');
    const v = evaluate(src, ctx);
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return str(v);
  });
}
