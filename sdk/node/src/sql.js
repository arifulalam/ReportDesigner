/**
 * Ready-made `dataSource` for `sql` sources.
 *
 *   const sql = sqlProvider({ main: new DatabaseSync('sales.db') });   // node:sqlite or better-sqlite3
 *   new ReportEngine({ dataSource: sql });
 *
 * The report's `connection` names an entry in the registry (a missing/empty name uses the first one).
 * `@Name` tokens in the query are bound from the report parameters of the same name (missing -> NULL);
 * quoted strings, "identifiers", [identifiers] and comments are left alone.
 *
 * A connection is either
 *   - an object with prepare(sql).all(...values)   (node:sqlite DatabaseSync, better-sqlite3), or
 *   - a function (sql, values, names) => rows[]      sql uses `?` placeholders, values are in order.
 *     The engine is synchronous, so the function must return rows, not a promise.
 */

/** Rewrites `@Name` outside quotes/comments to `?`; returns the new text and the names in order. */
export function bindNamed(text, placeholder = () => '?') {
  const names = [];
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n) { if (text[j] === c) { if (text[j + 1] === c) { j += 2; continue; } break; } j++; }
      out += text.slice(i, j + 1); i = j + 1;
    } else if (c === '[') {
      const j = text.indexOf(']', i);
      const e = j < 0 ? n : j + 1;
      out += text.slice(i, e); i = e;
    } else if (c === '-' && text[i + 1] === '-') {
      let j = text.indexOf('\n', i); if (j < 0) j = n;
      out += text.slice(i, j); i = j;
    } else if (c === '/' && text[i + 1] === '*') {
      const j = text.indexOf('*/', i + 2);
      const e = j < 0 ? n : j + 2;
      out += text.slice(i, e); i = e;
    } else if (c === '@' && /[A-Za-z_]/.test(text[i + 1] ?? '') && !/[@\w]/.test(text[i - 1] ?? '')) {
      let j = i + 1;
      while (j < n && /\w/.test(text[j])) j++;
      names.push(text.slice(i + 1, j));
      out += placeholder(names.length);
      i = j;
    } else { out += c; i++; }
  }
  return { text: out, names };
}

function dbValue(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object') return v instanceof Date ? v.toISOString() : JSON.stringify(v);
  return v;
}

function cell(v) {
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Date) return v.toISOString();
  if (v && typeof v === 'object' && typeof v.length === 'number' && ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
  return v;
}

/**
 * @param {Record<string, object|Function>} connections
 * @param {{ commandTimeoutSeconds?: number }} [_options]
 * @returns {(ds: object, params: object) => object[]}
 */
export function sqlProvider(connections) {
  const names = Object.keys(connections ?? {});
  if (!names.length) throw new Error('sqlProvider needs at least one connection');
  return (ds, params) => {
    if (ds.type !== 'sql') throw new Error(`sqlProvider handles only "sql" sources, not "${ds.type}" (source "${ds.name}")`);
    const key = ds.connection ? ds.connection : names[0];
    const conn = connections[key];
    if (conn === undefined) throw new Error(`connection "${key}" is not registered (source "${ds.name}"); registered: ${names.join(', ')}`);
    if (!ds.query) throw new Error(`source "${ds.name}" has no query`);
    const { text, names: used } = bindNamed(ds.query);
    const values = used.map(nm => dbValue(params?.[nm]));
    const rows = typeof conn === 'function' ? conn(text, values, used) : conn.prepare(text).all(...values);
    if (!Array.isArray(rows)) throw new Error(`connection "${key}" did not return an array of rows`);
    return rows.map(r => {
      const o = {};
      for (const k of Object.keys(r)) o[k] = cell(r[k]);
      return o;
    });
  };
}
