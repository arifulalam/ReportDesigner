# ReportDesigner for .NET

Render **ReportDesigner** reports to PDF, HTML, Excel and Word from C#, VB.NET or F#: ASP.NET, WinForms, WPF, services and console apps. Runs on **.NET Framework 4.6.1+ (including 4.8)**, .NET Core and .NET 5-9. The native Rust engine is included.

```
dotnet add package ReportDesigner
```
or `Install-Package ReportDesigner`. Windows (x64, x86), Linux (x64, arm64) and macOS (Apple silicon, Intel). Classic `packages.config` projects work: the right `rdnext.dll` is copied next to your program and loaded by process bitness.

## Quick start

```csharp
using ReportDesigner;

using var engine = new ReportEngine();                      // keep one for the whole application
var request = ReportRequest.FromFile("invoice.report.json")
    .Param("Region", "EU")
    .Param("MinAmount", 500);
request.Data["invoices"] = rows;                            // IEnumerable<IDictionary<string, object?>>

byte[] pdf  = engine.RenderPdf(request);
string html = engine.RenderHtml(request);
byte[] xlsx = engine.RenderXlsx(request);
byte[] docx = engine.RenderDocx(request);
File.WriteAllBytes("invoice.pdf", pdf);
```
```vb
Using engine As New ReportEngine()
    Dim request = ReportRequest.FromFile("invoice.report.json").Param("Region", "EU")
    request.Data("invoices") = rows
    File.WriteAllBytes("invoice.pdf", engine.RenderPdf(request))
End Using
```
The engine is thread-safe: register it as a singleton in ASP.NET.

## Data

Register ADO.NET connections once and the report's `@Name` queries run with bound parameters (SQL Server, SQLite, or any ADO.NET provider):

```csharp
engine.Connections.Register("main",  () => new SqlConnection(connectionString));
engine.Connections.Register("local", () => new SqliteConnection("Data Source=app.db"));
```
Or pass rows you already have (EF Core, Dapper, DTOs) in `request.Data`.

## Fonts

Built-in fonts cover Latin text. For other scripts (Bengali, Arabic, Hindi, CJK ...) add a font once at startup; text in the report then uses it, with automatic fallback between fonts:

```csharp
engine.AddFont(File.ReadAllBytes("NotoSansBengali-Regular.ttf"));
```

## What you get

- **Real report features:** bands and groups, running totals and summaries, parameters, expressions, subreports, cross-tabs, charts, barcodes and QR codes, sparklines, images, conditional formatting, page headers and footers.
- **Four outputs from one definition:** HTML, PDF, Excel (.xlsx) and Word (.docx).
- **Real-world text:** embedded subset fonts, Bengali / Arabic / Indic shaping, right-to-left and mixed-direction lines, font fallback.
- **Nothing else to install:** no browser, no LibreOffice, no system fonts, no network access. The engine does not read files; you pass data in.
- **Identical output everywhere:** HTML and PDF are byte-for-byte the same in every language (verified against golden files in CI).
- **Visual designer:** reports are JSON files created in the ReportDesigner designer (runs in any browser), or written by hand.

## Framework guides

ASP.NET Core, ASP.NET Framework (MVC / Web API / Web Forms), WinForms and WPF: <https://github.com/arifulalam/ReportDesigner/blob/main/docs/dotnet.md>.


## Other languages

The same engine is available for [.NET](https://www.nuget.org/packages/ReportDesigner), [Node.js](https://www.npmjs.com/package/@syncmachine/reportdesigner), [Python](https://pypi.org/project/reportdesigner/), [Rust](https://crates.io/crates/reportdesigner), Java and PHP, and for any other language through a small C interface. Guides for each language and its frameworks: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>.

## Links

- Documentation: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>
- Source and issues: <https://github.com/arifulalam/ReportDesigner>
- Changelog: <https://github.com/arifulalam/ReportDesigner/blob/main/CHANGELOG.md>

## Licence

Apache-2.0. See `LICENSE`.
