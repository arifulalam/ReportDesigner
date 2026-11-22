# ReportDesigner for .NET

`netstandard2.0` wrapper over the native engine (`rdnext.dll`, Rust). Runs on **.NET Framework 4.6.1+ (incl. 4.8), .NET 6/8+, Mono**, x86 and x64.

```csharp
using ReportDesigner;

using var engine = new ReportEngine();
engine.Connections.Register("main", () => new SqlConnection(connectionString));   // SQL Server
// engine.Connections.Register("local", () => new SqliteConnection("Data Source=app.db")); // SQLite (any ADO.NET driver works)
engine.AddFont(File.ReadAllBytes("NotoSansBengali-Regular.ttf"));                   // optional: Bengali, Arabic, ...

var request = ReportRequest.FromFile("invoice.report.json").Param("Region", "EU");
File.WriteAllBytes("invoice.pdf", engine.RenderPdf(request));
string html = engine.RenderHtml(request);
```

* SQL data sources: the report's `query` uses `@Name` parameters, bound from report parameters of the same name.
  Subreport queries run with the subreport's own link parameters, per parent row.
* VB.NET: same API (`Dim engine As New ReportEngine()`).
* ASP.NET: keep one `ReportEngine` as a singleton; rendering is thread-safe.
* Native library: the NuGet package ships `runtimes/<rid>/native/` and, for .NET Framework projects, copies
  `x86\rdnext.dll` and `x64\rdnext.dll` next to your app; the right one is loaded by process bitness.
  Windows builds are statically linked (no Visual C++ redistributable needed).

## Build and test

```
cargo build -p rdnext-capi --release            # Linux; see .github/workflows/ci.yml for the Windows x86/x64 builds
mkdir -p dotnet/native/linux-x64 && cp target/release/librdnext.so dotnet/native/linux-x64/
dotnet test dotnet/tests/ReportDesigner.Tests
dotnet pack dotnet/src/ReportDesigner -c Release
```
