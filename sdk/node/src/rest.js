/**
 * Ready-made `dataSource` for `rest` sources.
 *
 *   const rest = restProvider({ main: 'https://api.example.com/' });
 *   new ReportEngine({ dataSource: rest });
 *
 * The engine calls `dataSource` synchronously, so a connection is either
 *   - a base URL string (an HTTP GET is made for you by shelling out to `curl`, which every supported OS
 *     ships; this runs as a separate process, so it works even when the endpoint is served by this same
 *     Node process, unlike a worker-thread/Atomics.wait fetch which would deadlock against it), or
 *   - a function (url, params) => rows[]   your own synchronous fetch (e.g. a cache, a mock, or a
 *     blocking HTTP client) — url is the request's query with `@Name` tokens already substituted.
 *
 * The report's `connection` names a registry entry (empty -> the first one). `query` is a path (joined to
 * the base URL) or a full URL, with `@Name` tokens replaced by the URL-encoded value of the report parameter
 * of the same name (missing -> empty string). The response body must be JSON: either an array, or an object
 * with exactly one array-valued property (so `{"data": [...]}`-style envelopes work too).
 */
import { execFileSync } from 'node:child_process';

/** Replaces `@Name` (outside quoted strings) with the URL-encoded value of `params[Name]` (missing/null -> ""). */
export function substitute(text, params) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== c) j++;
      const e = Math.min(j + 1, n);
      out += text.slice(i, e); i = e;
    } else if (c === '@' && /[A-Za-z_]/.test(text[i + 1] ?? '') && !/[@\w]/.test(text[i - 1] ?? '')) {
      let j = i + 1;
      while (j < n && /\w/.test(text[j])) j++;
      const name = text.slice(i + 1, j);
      const v = params?.[name];
      out += encodeURIComponent(v === undefined || v === null ? '' : v);
      i = j;
    } else { out += c; i++; }
  }
  return out;
}

function join(base, path) {
  if (!path) return base;
  if (/^https?:\/\//i.test(path)) return path;
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '');
}

function rowsOf(body, source) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') {
    const arrays = Object.values(body).filter(Array.isArray);
    if (arrays.length === 1) return arrays[0];
    if (arrays.length === 0) throw new Error(`source "${source}": REST response is a JSON object with no array property`);
    throw new Error(`source "${source}": REST response is a JSON object with more than one array property; return the array directly or narrow it to one`);
  }
  throw new Error(`source "${source}": REST response is ${body === null ? 'null' : typeof body}, not a JSON array`);
}

/** Blocking GET via `curl` (a separate process, so this never deadlocks against this Node process's own event loop). */
function fetchSync(url) {
  const marker = '\n__RDNEXT_STATUS__';
  let out;
  try {
    out = execFileSync('curl', ['-s', '-S', '-w', `${marker}%{http_code}`, url], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    throw new Error(`GET ${url}: ${e.stderr ? e.stderr.toString().trim() : e.message} (restProvider shells out to curl; pass a connection function instead if curl isn't available)`);
  }
  const i = out.lastIndexOf(marker);
  if (i < 0) throw new Error(`GET ${url}: curl gave no status code`);
  return { status: Number(out.slice(i + marker.length)), text: out.slice(0, i) };
}

/**
 * @param {Record<string, string|Function>} connections
 * @returns {(ds: object, params: object) => object[]}
 */
export function restProvider(connections) {
  const names = Object.keys(connections ?? {});
  if (!names.length) throw new Error('restProvider needs at least one connection');
  return (ds, params) => {
    if (ds.type !== 'rest') throw new Error(`restProvider handles only "rest" sources, not "${ds.type}" (source "${ds.name}")`);
    const key = ds.connection ? ds.connection : names[0];
    const conn = connections[key];
    if (conn === undefined) throw new Error(`connection "${key}" is not registered (source "${ds.name}"); registered: ${names.join(', ')}`);
    if (!ds.query) throw new Error(`source "${ds.name}" has no query`);
    const path = substitute(ds.query, params);
    let body;
    if (typeof conn === 'function') {
      body = conn(path, params);
    } else {
      const url = join(conn, path);
      const { status, text } = fetchSync(url);
      if (status < 200 || status >= 300) throw new Error(`GET ${url}: HTTP ${status}`);
      try { body = JSON.parse(text); } catch { throw new Error(`GET ${url}: bad JSON body`); }
    }
    return rowsOf(body, ds.name);
  };
}
