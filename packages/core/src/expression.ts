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

export interface EvalContext {
  row?: Record<string, unknown>;           // current detail row
  rows?: Record<string, unknown>[];        // current aggregate scope rows
  scopes?: Record<string, Record<string, unknown>[]>; // named scopes: group names + "report"
  parameters?: Record<string, unknown>;
  variables?: Record<string, unknown>;     // script-settable
  groupValues?: Record<string, unknown>;   // current group key values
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
  const peek = () => toks[p];
  const next = () => toks[p++];

  function expr(): Ast { return ternary(); }

  function ternary(): Ast {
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
  function unary(): Ast {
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
  return result;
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
          if (typeof l === 'string' || typeof r === 'string') return String(l ?? '') + String(r ?? '');
          return Number(l) + Number(r);
        case '-': return Number(l) - Number(r);
        case '*': return Number(l) * Number(r);
        case '/': return Number(l) / Number(r);
        case '%': return Number(l) % Number(r);
        case '==': return l === r || (l != null && r != null && String(l) === String(r));
        case '!=': return !(l === r || (l != null && r != null && String(l) === String(r)));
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
      case 'runningsum': return nums(args[0], ctx).reduce((a, b) => a + b, 0); // evaluated incrementally by engine
      case 'runningcount': return rows.length;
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
        const scopeName = evalAst(args[1], ctx) ?? 'report';
        const scopeRows = ctx.scopes?.[scopeName] ?? ctx.rows ?? [];
        const inner = evalAst((args[0] as any).args?.[0] ?? args[0], { ...ctx, rows: scopeRows });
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

  const a = (i: number) => evalAst(args[i], ctx);
  switch (low) {
    case 'iif': case 'if': return truthy(a(0)) ? a(1) : a(2);
    case 'isnull': case 'coalesce': case 'nvl': {
      for (let i = 0; i < args.length; i++) { const v = a(i); if (v != null) return v; }
      return null;
    }
    case 'upper': return String(a(0) ?? '').toUpperCase();
    case 'lower': return String(a(0) ?? '').toLowerCase();
    case 'trim': return String(a(0) ?? '').trim();
    case 'len': case 'length': return String(a(0) ?? '').length;
    case 'left': return String(a(0) ?? '').slice(0, Number(a(1)));
    case 'right': return String(a(0) ?? '').slice(-Number(a(1)));
    case 'mid': case 'substring': return String(a(0) ?? '').substring(Number(a(1)) - 1, Number(a(1)) - 1 + Number(a(2)));
    case 'concat': return args.map(x => String(evalAst(x, ctx) ?? '')).join('');
    case 'replace': return String(a(0) ?? '').split(String(a(1))).join(String(a(2)));
    case 'round': { const d = Number(a(1) ?? 0); const m = 10 ** d; return Math.round(Number(a(0)) * m) / m; }
    case 'floor': return Math.floor(Number(a(0)));
    case 'ceil': case 'ceiling': return Math.ceil(Number(a(0)));
    case 'abs': return Math.abs(Number(a(0)));
    case 'min2': case 'least': return Math.min(...args.map(x => Number(evalAst(x, ctx))));
    case 'max2': case 'greatest': return Math.max(...args.map(x => Number(evalAst(x, ctx))));
    case 'year': return new Date(a(0)).getFullYear();
    case 'month': return new Date(a(0)).getMonth() + 1;
    case 'day': return new Date(a(0)).getDate();
    case 'hour': return new Date(a(0)).getHours();
    case 'minute': return new Date(a(0)).getMinutes();
    case 'today': { const d = clock(ctx); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
    case 'now': return clock(ctx);
    case 'dateadd': { const d = new Date(a(0)); const n = Number(a(2)); const u = String(a(1)).toLowerCase();
      if (u.startsWith('d')) d.setDate(d.getDate() + n);
      else if (u.startsWith('m') && !u.startsWith('mi')) d.setMonth(d.getMonth() + n);
      else if (u.startsWith('y')) d.setFullYear(d.getFullYear() + n);
      else if (u.startsWith('h')) d.setHours(d.getHours() + n);
      else if (u.startsWith('mi')) d.setMinutes(d.getMinutes() + n);
      return d;
    }
    case 'datediff': { const u = String(a(0)).toLowerCase(); const d1 = new Date(a(1)).getTime(), d2 = new Date(a(2)).getTime(); const ms = d2 - d1;
      if (u.startsWith('d')) return Math.floor(ms / 86400000);
      if (u.startsWith('h')) return Math.floor(ms / 3600000);
      if (u.startsWith('m')) return Math.floor(ms / 60000);
      return Math.floor(ms / 1000);
    }
    case 'formatdate': return formatDate(a(0), String(a(1) ?? 'yyyy-MM-dd'));
    case 'formatnumber': case 'format': return formatNumber(a(0), String(a(1) ?? '#,##0.##'));
    case 'formatcurrency': return formatNumber(a(0), String(a(1) ?? '#,##0.00'), String(a(2) ?? '$'));
    case 'tonumber': return Number(a(0));
    case 'tostring': case 'text': {
      const v = a(0); if (v == null) return '';
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return String(v);
    }
    case 'contains': return String(a(0) ?? '').includes(String(a(1) ?? ''));
    case 'startswith': return String(a(0) ?? '').startsWith(String(a(1) ?? ''));
    case 'endswith': return String(a(0) ?? '').endsWith(String(a(1) ?? ''));
    case 'in': { const v = a(0); for (let i = 1; i < args.length; i++) if (v === a(i)) return true; return false; }
    case 'pagenum': return ctx.variables?.__pageNum ?? 1;
    case 'totalpages': return ctx.variables?.__totalPages ?? 1;
    case 'reportname': return ctx.variables?.__reportName ?? '';
    case 'newid': return crypto.randomUUID?.() ?? Math.random().toString(36).slice(2);
  }
  throw new Error(`Unknown function '${name}'`);
}

function nums(arg: Ast, ctx: EvalContext): number[] {
  const f = fieldName(arg);
  const rows = ctx.rows ?? [];
  return rows.map(r => Number(getPath(r, f))).filter(n => !isNaN(n));
}

function fieldName(ast: Ast): string {
  if (ast.k === 'field' || ast.k === 'ident') return ast.v;
  throw new Error('Expected field reference');
}

export function formatDate(v: any, mask: string): string {
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return String(v ?? '');
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  return mask
    .replace('yyyy', String(d.getFullYear()))
    .replace('yy', String(d.getFullYear()).slice(2))
    .replace('MM', pad(d.getMonth() + 1))
    .replace('dd', pad(d.getDate()))
    .replace('HH', pad(d.getHours()))
    .replace('mm', pad(d.getMinutes()))
    .replace('ss', pad(d.getSeconds()));
}

export function formatNumber(v: any, mask = '#,##0.##', currency = ''): string {
  const n = Number(v);
  if (isNaN(n)) return String(v ?? '');
  const dec = (mask.split('.')[1] ?? '').length;
  const grouped = mask.includes(',');
  let [int, frac] = Math.abs(n).toFixed(dec).split('.');
  if (grouped) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '-' : '') + currency + int + (frac ? '.' + frac : '');
}

/** injected clock (RenderOptions.now) or the system clock */
function clock(ctx: EvalContext): Date {
  const n = ctx.variables?.__now;
  return n instanceof Date ? new Date(n.getTime()) : new Date();
}

const cache = new Map<string, Ast>();

export function evaluate(src: string, ctx: EvalContext): any {
  if (src == null || src === '') return undefined;
  let ast = cache.get(src);
  if (!ast) {
    ast = parse(tokenize(src));
    cache.set(src, ast);
  }
  return evalAst(ast, ctx);
}

/** interpolate {Expr} inside a text literal */
export function interpolate(text: string, ctx: EvalContext): string {
  return text.replace(/\{([^{}]+)\}/g, (_, inner) => {
    let src = inner.trim();
    // allow ?ParamName shorthand inside expressions
    src = src.replace(/\?([A-Za-z_]\w*)/g, '{?$1}');
    const v = evaluate(src, ctx);
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v);
  });
}
