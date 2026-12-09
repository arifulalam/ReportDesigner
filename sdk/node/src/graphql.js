/**
 * Ready-made `dataSource` for `graphql` sources.
 *
 *   const gql = graphqlProvider({ main: 'https://api.example.com/graphql' });
 *   new ReportEngine({ dataSource: gql });
 *
 * The engine calls `dataSource` synchronously, so a connection is either
 *   - an endpoint URL string (a POST is made for you by shelling out to `curl`, for the same reason
 *     restProvider does: it runs as a separate process, so it never deadlocks against this Node process's
 *     own event loop, even when the endpoint is served by it), or
 *   - a function (body) => response   your own synchronous POST (e.g. a cache, a mock, or a blocking HTTP
 *     client) — body is `{query, variables}`; return the parsed JSON response.
 *
 * The report's `connection` names a registry entry (empty -> the first one). `query` is the GraphQL query
 * text itself (not a URL). Report parameters are sent as GraphQL `variables`, matched by name — the query
 * declares which ones it wants (`query($Region: String) { ... }`); parameters it doesn't reference are simply
 * ignored by the server. The response must be `{"data": {...}}` with no (or an empty) top-level `errors`
 * array; `data` must have exactly one field (the query's result), which must be an array, or an object with
 * exactly one array-valued property (one level deep, for Relay-style `{ people: { nodes: [...] } }` wrappers).
 */
import { execFileSync } from 'node:child_process';

function dataOf(body, source) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error(`source "${source}": GraphQL response is ${body === null ? 'null' : Array.isArray(body) ? 'an array' : typeof body}, not a JSON object`);
  }
  if (Array.isArray(body.errors) && body.errors.length) {
    const first = body.errors[0]?.message ?? '(no message)';
    throw new Error(`source "${source}": GraphQL errors (${body.errors.length}): ${first}`);
  }
  if (!('data' in body)) throw new Error(`source "${source}": GraphQL response has no "data"`);
  const data = body.data;
  if (data === null) throw new Error(`source "${source}": GraphQL response's "data" is null`);
  if (typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`source "${source}": GraphQL response's "data" is ${Array.isArray(data) ? 'an array' : typeof data}, not a JSON object`);
  }
  const keys = Object.keys(data);
  if (keys.length !== 1) {
    throw new Error(`source "${source}": GraphQL response's "data" must have exactly one field (the query's result), has ${keys.length}`);
  }
  return unwrapRows(data[keys[0]], source);
}

function unwrapRows(value, source) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    const arrays = Object.values(value).filter(Array.isArray);
    if (arrays.length === 1) return arrays[0];
    if (arrays.length === 0) throw new Error(`source "${source}": GraphQL query result has no array property`);
    throw new Error(`source "${source}": GraphQL query result has more than one array property; narrow the query to one list field`);
  }
  throw new Error(`source "${source}": GraphQL query result is ${value === null ? 'null' : typeof value}, not a list`);
}

/** Blocking POST via `curl` (a separate process; see the module doc for why). */
function postSync(url, body) {
  const marker = '\n__RDNEXT_STATUS__';
  let out;
  try {
    out = execFileSync(
      'curl',
      ['-s', '-S', '-w', `${marker}%{http_code}`, '-H', 'Content-Type: application/json', '--data-binary', '@-', url],
      { encoding: 'utf8', input: JSON.stringify(body), maxBuffer: 64 * 1024 * 1024 },
    );
  } catch (e) {
    throw new Error(`POST ${url}: ${e.stderr ? e.stderr.toString().trim() : e.message} (graphqlProvider shells out to curl; pass a connection function instead if curl isn't available)`);
  }
  const i = out.lastIndexOf(marker);
  if (i < 0) throw new Error(`POST ${url}: curl gave no status code`);
  return { status: Number(out.slice(i + marker.length)), text: out.slice(0, i) };
}

/**
 * @param {Record<string, string|Function>} connections
 * @returns {(ds: object, params: object) => object[]}
 */
export function graphqlProvider(connections) {
  const names = Object.keys(connections ?? {});
  if (!names.length) throw new Error('graphqlProvider needs at least one connection');
  return (ds, params) => {
    if (ds.type !== 'graphql') throw new Error(`graphqlProvider handles only "graphql" sources, not "${ds.type}" (source "${ds.name}")`);
    const key = ds.connection ? ds.connection : names[0];
    const conn = connections[key];
    if (conn === undefined) throw new Error(`connection "${key}" is not registered (source "${ds.name}"); registered: ${names.join(', ')}`);
    if (!ds.query) throw new Error(`source "${ds.name}" has no query`);
    const body = { query: ds.query, variables: params ?? {} };
    let response;
    if (typeof conn === 'function') {
      response = conn(body);
    } else {
      const { status, text } = postSync(conn, body);
      if (status < 200 || status >= 300) throw new Error(`POST ${conn}: HTTP ${status}`);
      try { response = JSON.parse(text); } catch { throw new Error(`POST ${conn}: bad JSON body`); }
    }
    return dataOf(response, ds.name);
  };
}
