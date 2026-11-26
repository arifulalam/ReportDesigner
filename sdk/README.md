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
| Rust | `crates/reportdesigner` | native (no FFI) | stable Rust, edition 2021 |
| Browser / Node WASM | `crates/rdnext-wasm` | wasm-bindgen | modern browsers |
| Anything else | `crates/rdnext-capi` | C ABI header `rdnext.h` (see `docs/c-abi.md`) | any |

Common shape: `engine = ReportEngine(dataSource?)`, `engine.addFont(bytes)`, `engine.renderHtml(request)`, `engine.renderPdf(request)`,
`featuresUsed(report, tier)`. A *request* is `{ report, parameters, data, subreports, now, tier, grants }`.
The data-source callback receives the source definition and the report parameters and returns rows; SQL itself is run by the host
(ADO.NET, JDBC, PDO, DB-API, ...), so any database works.

## Ready-made SQL providers

For `sql` sources every SDK ships a provider (Rust: SQLite built in, other databases through your closure), so a connection registry is all you write. The report's `connection` names a
registry entry (empty = the first one); `@Name` in the query is bound from the report parameter of the same name (missing = NULL;
quotes, `[identifiers]` and comments are skipped).

```js
// Node: node:sqlite or better-sqlite3 objects, or a synchronous (sql, values) => rows function using `?`
new ReportEngine({ dataSource: sqlProvider({ main: new DatabaseSync('sales.db') }) });
```
```python
# Python: any DB-API driver (sqlite3, pyodbc, pymssql ...); a factory is opened and closed per query
ReportEngine(data_source=SqlProvider({"main": lambda: pyodbc.connect(CONN_STR)}))
```
```php
// PHP: PDO (pdo_sqlite, pdo_sqlsrv, pdo_odbc, pdo_dblib ...), instance or factory
new ReportEngine(new SqlProvider(['main' => fn() => new PDO('sqlsrv:Server=.;Database=Sales')]));
```
```rust
// Rust: SQLite (feature `sqlite`) or your own closure
engine.data_source(SqliteProvider::new().path("main", "sales.db").into_data_source());
```
```csharp
// .NET: ADO.NET, any DbProviderFactory (Microsoft.Data.SqlClient, Microsoft.Data.Sqlite, ...)
```
The engine renders synchronously, so Node needs a synchronous driver (SQLite). For SQL Server from Node, load the rows yourself
with `mssql` before rendering and pass them in `data` (a `memory` source), or run the query in a worker and hand the rows over.
```java
// Java: JDBC (SQL Server, SQLite, ... any driver on the classpath); no JSON library needed
JdbcDataSourceProvider sql = new JdbcDataSourceProvider()
    .register("main", () -> DriverManager.getConnection("jdbc:sqlserver://.;databaseName=Sales;integratedSecurity=true"));
try (ReportEngine e = new ReportEngine(sql)) { ... }
```

Library lookup order: `RDNEXT_LIB` env var, then `native/<platform>-<arch>/` next to the package, then `target/release/` (repo checkout), then the system search path.

## Installing a release

Packages carry the native library for Windows (x64, x86), Linux (x64, arm64) and macOS (arm64, x64); nothing else to install.

```
npm install @syncmachine/reportdesigner          # Node 18+
pip install reportdesigner                # Python 3.8+
dotnet add package ReportDesigner         # .NET Framework 4.6.1+ / .NET 6+
```
Java: add the jar from the GitHub release (JNA is its only dependency). PHP: unzip `reportdesigner-php-<version>.zip` and `require` its `src/`, or `composer require reportdesigner/reportdesigner` and copy the zip's `native/` folder next to it. See `RELEASING.md` for how releases are made.

Every SDK also exports Excel and Word: `renderXlsx` / `renderDocx` (Node, PHP, Java, .NET), `render_xlsx` / `render_docx` or `render(req, "xlsx")` (Python).

Run everything: `cargo build -p rdnext-capi --release && sdk/test-all.sh`
