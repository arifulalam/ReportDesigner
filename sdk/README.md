# SDKs

All SDKs are thin wrappers over the same native library (`rdnext`, C ABI v1, see `crates/rdnext-capi/include/rdnext.h`).
Every one is tested against the **same fixtures** (`sdk/fixtures`): the sample invoice must render to HTML and PDF that are
byte-identical to the golden files, and a SQL data source must reach the host callback with the defaulted report parameters.

| Language | Folder | Mechanism | Min. version |
|---|---|---|---|
| .NET (C#, VB.NET) | `dotnet/` | P/Invoke, ADO.NET data sources | .NET Framework 4.6.1+, .NET 6+ |
| Node.js | `sdk/node` | koffi | Node 18+ |
| Python | `sdk/python` | ctypes (no dependencies) | 3.8+ |
| Java | `sdk/java` | JNA | Java 8+ |
| PHP | `sdk/php` | ext-ffi (`ffi.enable=1`) | 8.0+ |
| Browser / Node WASM | `crates/rdnext-wasm` | wasm-bindgen | modern browsers |

Common shape: `engine = ReportEngine(dataSource?)`, `engine.addFont(bytes)`, `engine.renderHtml(request)`, `engine.renderPdf(request)`,
`featuresUsed(report, tier)`. A *request* is `{ report, parameters, data, subreports, now, tier, grants }`.
The data-source callback receives the source definition and the report parameters and returns rows; SQL itself is run by the host
(ADO.NET, JDBC, PDO, DB-API, ...), so any database works.

Library lookup order: `RDNEXT_LIB` env var, then `native/<platform>-<arch>/` next to the package, then `target/release/` (repo checkout), then the system search path.

Run everything: `cargo build -p rdnext-capi --release && sdk/test-all.sh`
