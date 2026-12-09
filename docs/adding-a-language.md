# Adding a language or framework binding

A binding is small (a few hundred lines) because the engine does the work. This page is the contract; follow it and the new
SDK joins the others in the conformance tests, the release pipeline and these docs.

## What a binding must provide

1. **Load the native library**: by explicit path (`RDNEXT_LIB`), then the packaged per-platform copy, then the OS search path.
   Check `rd_abi_version()` against the header's `RD_ABI_VERSION` and refuse a mismatch with a clear message.
2. **An engine type**: create in the constructor (`rd_engine_new`), free on dispose/close/finaliser, never double-free; one per
   process; safe to share between threads for rendering.
3. **`addFont(bytes, family?)`** to `rd_add_font`.
4. **Four render methods** (`html`, `pdf`, `xlsx`, `docx`) to `rd_render`, taking a request in the idiomatic form of the language
   (dictionary/object/struct) **or** a JSON string. Build the request JSON with: `report`, `parameters`, `data`, `subreports`,
   `now` (ISO-8601 UTC; default to the current time), `tier`, `grants`. Convert dates to ISO strings, decimals to numbers, binary to base64.
5. **Return values**: HTML as a string (UTF-8); PDF/XLSX/DOCX as the language's byte-array type. Free every `RdBuffer` after copying.
6. **Errors**: a non-zero return becomes the language's exception carrying the UTF-8 message from `out`.
7. **Data-source callback**: expose `dataSource(ds, params) -> rows`, install it as `RdDataCallback`, serialise the rows to a JSON array
   and write them with `rd_sink_write`. Catch every exception inside the callback and turn it into an error message with a non-zero
   return; **never let one propagate into native code**. Keep the callback object alive for the whole render.
8. **`featuresUsed(report, tier?)`** to `rd_features_used`.
9. **A SQL provider** following the shared convention (below), built on the language's standard database layer.
10. **Docs**: a page in this folder, one tested example, a row in `sdk/README.md` and the table in `docs/README.md`.

### The SQL provider convention

Same behaviour in every language, so reports are portable:

- A registry of named connections; the first registered is the default; the report's `connection` selects one; an unknown name
  fails with `connection "x" is not registered ... registered: a, b`.
- Only `type: "sql"`; anything else fails with `... handles only "sql" sources`.
- `@Name` tokens in `query` become the driver's placeholders and are bound from the report parameter of the same name; a missing
  parameter is `NULL`; booleans bind as 0/1. The tokenizer must skip `'strings'`, `"identifiers"`, `` `identifiers` ``, `[identifiers]`,
  `-- line` and `/* block */` comments, and `@@globals`, and only treat `@` as a parameter when it is not preceded by a word
  character. Reuse the existing implementations (`bindNamed` in Node, `bind_named` in Python/Rust, `SqlProvider::bindNamed` in PHP,
  `JdbcDataSourceProvider.bindNamed` in Java) and copy their test cases.
- Rows come back as objects keyed by column label; dates as text, decimals as numbers (exact where the language allows),
  binary as base64.

### The REST provider convention

Same behaviour in every language:

- A registry of named connections (a base URL, or a callback that fetches the JSON body itself); the first registered is
  the default; the report's `connection` selects one; an unknown name fails with `connection "x" is not registered ...
  registered: a, b`.
- Only `type: "rest"`; anything else fails with `... handles only "rest" sources`.
- `query` is a path joined onto the base URL (or a full URL, detected by an `http://`/`https://` prefix, used as-is).
  `@Name` tokens in it are replaced with the URL-encoded value of the report parameter of the same name (missing/null ->
  empty string); the tokenizer skips `'strings'` and `"strings"` and only treats `@` as a parameter when not preceded by a
  word character (reuse `substitute` in Node/Python/Rust, `RestProvider::substitute` in PHP, `RestDataSourceProvider.substitute`
  in Java, `HttpDataSourceProvider.Substitute` in .NET, and copy their test cases).
- A GET is made with no extra dependency where the language's standard library allows one (`HttpURLConnection` in Java,
  `HttpClient` in .NET, `urllib` in Python, stdlib streams in PHP); Node shells out to `curl` because its engine callback is
  synchronous. The body must be JSON: an array, or an object with exactly one array-valued property (so `{"data": [...]}`
  envelopes work); anything else, or a non-2xx status, is a clear error naming the URL.

### The GraphQL provider convention

Same behaviour in every language:

- A registry of named connections (an endpoint URL, or a callback that sends the request itself); the first
  registered is the default; the report's `connection` selects one; an unknown name fails with `connection "x" is
  not registered ... registered: a, b`.
- Only `type: "graphql"`; anything else fails with `... handles only "graphql" sources`.
- `query` is the GraphQL query text itself (not a URL, unlike `rest`); an empty/missing query fails with
  `source "x" has no query`.
- Report parameters are sent as GraphQL `variables` directly (no `@Name` text substitution — idiomatic GraphQL
  variable binding instead); the query declares which ones it wants.
- A POST of `{"query": ..., "variables": ...}` is made with no extra dependency where the language's standard
  library allows one (`HttpURLConnection` in Java, `HttpClient` in .NET, `urllib` in Python, stdlib streams in PHP);
  Node shells out to `curl` for the same synchronous-callback reason as `rest`.
- The response must be `{"data": {...}}`. A non-empty top-level `errors` array fails with the first error's
  `message` and the total count. `data` must have exactly one field (the query's result); anything else fails with
  `"data" must have exactly one field ..., has N`. That one field's value must be an array, or an object with
  exactly one array-valued property one level deep (so Relay-style `{"people": {"nodes": [...]}}` wrappers work);
  anything else, or a non-2xx status, is a clear error naming the source.

## Tests every binding must pass

Put them in the SDK's own test suite and in CI (`.github/workflows/ci.yml`), using `sdk/fixtures`:

| Test | Fixture |
|---|---|
| Golden invoice renders **byte-identically** to the stored HTML and PDF | `invoice-request.json`, `invoice.golden.html`, `invoice.golden.pdf` |
| XLSX and DOCX start with the zip signature `PK\x03\x04` | same request |
| `sql` source reaches the data callback with defaulted parameters, rows render | `sql-request.json` |
| An exception inside the callback surfaces as the language's exception with your message | `sql-request.json` |
| A bad request raises the language's exception, not a crash | any malformed JSON |
| `featuresUsed` returns `used` and `unlicensed` | the invoice report |
| Engine disposal twice is harmless; use after dispose gives a clear error | |
| SQL provider: `bindNamed` cases, registry errors, a real SQLite round trip | see existing tests |

The golden files are produced by the TypeScript reference engine (`npm run conformance`); never edit them by hand.
If your binding's output differs, the bug is in the binding (usually text encoding: the request must be UTF-8, the JSON must
not be re-escaped, binary results must not go through a text type).

## Packaging

- Bundle the six native libraries: `win-x64`, `win-x86`, `linux-x64`, `linux-arm64`, `osx-arm64`, `osx-x64`. CI builds them as
  `native-*` artifacts and `scripts/stage-natives.mjs` copies them into each SDK folder; extend that script for the new layout.
- Add the language to `scripts/set-version.mjs` (one regex for the manifest) so tags stamp the version.
- Add a pack + publish step to `.github/workflows/release.yml` gated on a secret (the other registries show the pattern), and a
  smoke test that installs the package on a clean machine and compares with the golden PDF (`sdk/smoke`).
- Document the registry account setup in `RELEASING.md`.

## Adding a framework integration (not a new language)

Frameworks need no new binding: use the language SDK and write the 10-line glue. To add one to these docs:

1. Create **one engine per application** with the framework's lifecycle (singleton service, bean, provider, module, app state)
   and dispose it on shutdown.
2. Load fonts at startup from a resource the framework ships.
3. Read the report JSON from a path the framework deploys (resources/content root/`resource_path`) and cache the parsed value.
4. Turn the framework's data layer (ORM, query builder) into rows for `data`, or register a connection.
5. Return the bytes with the right `Content-Type` and `Content-Disposition`; move the render off the request thread/event loop
   when the framework is async.
6. Put a runnable version in `docs/examples/<language>-<framework>/` and run it before documenting it. Mark anything you did not run.
