# .NET (C#, VB.NET, F#)

Package `ReportDesigner` targets **netstandard2.0**: .NET Framework 4.6.1+ (incl. 4.8), .NET Core 3.1, .NET 5/6/7/8/9, Mono.
It bundles the native library for Windows x64/x86, Linux x64/arm64 and macOS arm64/x64.

```
dotnet add package ReportDesigner
```
or `Install-Package ReportDesigner` in the Package Manager Console. Classic `packages.config` projects work: the package copies
`x64\rdnext.dll` and `x86\rdnext.dll` next to your executable and the right one is loaded at run time (AnyCPU is fine).

## Minimal use

```csharp
using ReportDesigner;

using var engine = new ReportEngine();                       // keep one for the whole application
var request = ReportRequest.FromFile("invoice.report.json")
    .Param("Region", "EU")
    .Param("MinAmount", 500);
request.Data["invoices"] = rows;                             // IEnumerable<IDictionary<string, object?>>
request.Now = new DateTime(2026, 11, 26, 9, 0, 0, DateTimeKind.Utc);   // optional, for reproducible output

byte[] pdf  = engine.RenderPdf(request);
string html = engine.RenderHtml(request);
byte[] xlsx = engine.RenderXlsx(request);
byte[] docx = engine.RenderDocx(request);
File.WriteAllBytes("invoice.pdf", pdf);
```

```vb
Imports ReportDesigner

Using engine As New ReportEngine()
    Dim request = ReportRequest.FromFile("invoice.report.json").Param("Region", "EU")
    request.Data("invoices") = rows
    File.WriteAllBytes("invoice.pdf", engine.RenderPdf(request))
End Using
```

On .NET Framework 4.x without nullable annotations, read `object?` as `object`.

### Turning your objects into rows

`Data` takes dictionaries. A small helper turns any list of objects (EF Core, Dapper, DTOs) into rows:

```csharp
static class Rows
{
    public static IEnumerable<IDictionary<string, object?>> From<T>(IEnumerable<T> items)
    {
        var props = typeof(T).GetProperties().Where(p => p.CanRead && p.GetIndexParameters().Length == 0).ToArray();
        foreach (var item in items)
            yield return props.ToDictionary(p => p.Name, p => p.GetValue(item), StringComparer.Ordinal);
    }
}
request.Data["invoices"] = Rows.From(await db.Invoices.AsNoTracking().ToListAsync());
```
Dapper's `Query()` (untyped) already returns rows that implement `IDictionary<string, object>`.

## Data from SQL Server, SQLite, others

Register named connections once; the report's `connection` picks one (empty = the first registered). `@Name` in the query
binds the report parameter of the same name.

```csharp
engine.Connections.Register("main", () => new Microsoft.Data.SqlClient.SqlConnection(configuration.GetConnectionString("Sales")));
engine.Connections.Register("local", () => new Microsoft.Data.Sqlite.SqliteConnection("Data Source=cache.db"));
engine.Connections.CommandTimeoutSeconds = 60;
```
`System.Data.SqlClient` (.NET Framework) works the same: any `DbConnection` factory. For other source types, or your own
rules, implement `IDataSourceProvider` and assign `engine.DataSources`.

Ready-made REST source (`HttpClient`):

```csharp
engine.DataSources = new HttpDataSourceProvider().Register("main", "https://api.example.com/");
```
`query` is a path joined onto the base URL (or a full URL), with `@Name` tokens replaced by the URL-encoded report
parameter `Name` (missing -> empty string). The response body must be JSON: an array, or an object with exactly one
array-valued property (so `{"data": [...]}` works too). Register a `HttpDataSourceProvider.Fetch` delegate instead of a
URL for auth headers, another method, pagination, or a mock in tests. A report with both `sql` and `rest` sources needs
its own small `IDataSourceProvider` that dispatches on `request.Type` to a `DbDataSourceProvider`/`HttpDataSourceProvider`
of its own.

Ready-made GraphQL source (`HttpClient`):

```csharp
engine.DataSources = new GraphqlDataSourceProvider().Register("main", "https://api.example.com/graphql");
```
`query` is the GraphQL query text itself (not a URL); report parameters are sent as GraphQL `variables`, matched by
name. The response must be `{"data": {...}}` with no (or an empty) top-level `errors` array; `data` must have
exactly one field (the query's result), which must be an array, or an object with exactly one array-valued property
(one level deep, for Relay-style `{"people": {"nodes": [...]}}` wrappers). Register a `GraphqlDataSourceProvider.Fetch`
delegate instead of a URL for auth headers or a mock in tests.

## Fonts (Bengali, Arabic, CJK, brand fonts)

```csharp
engine.AddFont(File.ReadAllBytes("NotoSansBengali-Regular.ttf"));
engine.AddFont(File.ReadAllBytes("NotoSans-Regular.ttf"));          // Latin next to it
```
Load fonts at startup (not while rendering). Fonts shipped inside your app: `Assembly.GetManifestResourceStream` or a content file.

## ASP.NET Core

Register one engine as a singleton:

```csharp
// Program.cs
builder.Services.AddSingleton(sp =>
{
    var engine = new ReportEngine();
    engine.Connections.Register("main", () => new SqlConnection(builder.Configuration.GetConnectionString("Sales")));
    engine.AddFont(File.ReadAllBytes(Path.Combine(builder.Environment.ContentRootPath, "fonts", "NotoSansBengali-Regular.ttf")));
    return engine;
});
```

**Minimal API**

```csharp
app.MapGet("/invoices/{region}.pdf", (string region, ReportEngine engine, IWebHostEnvironment env) =>
{
    var request = ReportRequest.FromFile(Path.Combine(env.ContentRootPath, "Reports", "invoice.report.json"))
        .Param("Region", region);
    return Results.File(engine.RenderPdf(request), "application/pdf", $"invoices-{region}.pdf");
});
```

**MVC / Razor Pages / Web API controller**

```csharp
public class ReportsController(ReportEngine engine, IWebHostEnvironment env) : Controller   // C# 12; use a constructor on older versions
{
    [HttpGet("reports/invoice")]
    public IActionResult Invoice(string region = "")
    {
        var request = ReportRequest.FromFile(Path.Combine(env.ContentRootPath, "Reports", "invoice.report.json")).Param("Region", region);
        return File(engine.RenderPdf(request), "application/pdf", "invoice.pdf");        // FileContentResult
    }

    [HttpGet("reports/invoice.html")]
    public ContentResult InvoiceHtml() => Content(engine.RenderHtml(/* request */), "text/html");   // show inline in a page or iframe
}
```
Excel: `File(bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "invoice.xlsx")`; Word:
`"application/vnd.openxmlformats-officedocument.wordprocessingml.document"`.

Rendering is synchronous and CPU-bound. For heavy reports wrap it: `await Task.Run(() => engine.RenderPdf(request))`.
Copy the report files to the output folder (`<Content Include="Reports\**" CopyToOutputDirectory="PreserveNewest" />`).

## ASP.NET Framework (MVC 5, Web API 2, WebForms)

Create the engine once (static field or your IoC container; `Application_Start` is a good place):

```csharp
public static class Reporting
{
    public static readonly ReportEngine Engine = Create();
    static ReportEngine Create()
    {
        var e = new ReportEngine();
        e.Connections.Register("main", () => new System.Data.SqlClient.SqlConnection(
            System.Configuration.ConfigurationManager.ConnectionStrings["Sales"].ConnectionString));
        return e;
    }
}
```

**MVC 5**

```csharp
public ActionResult Invoice(string region)
{
    var request = ReportRequest.FromFile(Server.MapPath("~/Reports/invoice.report.json")).Param("Region", region);
    return File(Reporting.Engine.RenderPdf(request), "application/pdf", "invoice.pdf");
}
```

**Web API 2**

```csharp
public HttpResponseMessage Get(string region)
{
    var request = ReportRequest.FromFile(HostingEnvironment.MapPath("~/Reports/invoice.report.json")).Param("Region", region);
    var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Reporting.Engine.RenderPdf(request)) };
    response.Content.Headers.ContentType = new MediaTypeHeaderValue("application/pdf");
    return response;
}
```

**WebForms** (`.aspx.cs` or `.ashx`)

```csharp
byte[] pdf = Reporting.Engine.RenderPdf(request);
Response.Clear();
Response.ContentType = "application/pdf";
Response.AddHeader("Content-Disposition", "inline; filename=invoice.pdf");
Response.BinaryWrite(pdf);
Response.End();
```

IIS notes: the app pool must be able to load native DLLs from the `bin` folder (the default); set the pool to 64-bit
(`Enable 32-Bit Applications = False`) to use `x64\rdnext.dll`, or leave it 32-bit to use `x86\rdnext.dll`.

## Desktop: WinForms, WPF

Render to a file or temp file and open it, or show the HTML in a `WebView2` control.

```csharp
// WinForms / WPF button handler
var request = ReportRequest.FromFile("Reports\\invoice.report.json").Param("Region", RegionBox.Text);
var path = Path.Combine(Path.GetTempPath(), "invoice.pdf");
File.WriteAllBytes(path, await Task.Run(() => App.Engine.RenderPdf(request)));
Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });          // default PDF viewer
```

```csharp
// preview inside the app (Microsoft.Web.WebView2)
await webView.EnsureCoreWebView2Async();
webView.CoreWebView2.NavigateToString(engine.RenderHtml(request));
```
Printing: open the PDF with the shell verb `print`, or print the WebView2 content.

### Drop-in viewer control (WinForms)

`dotnet add package ReportDesigner.WinForms` gives you `ReportDesigner.WinForms.ReportViewer`, a `UserControl` with a
toolbar (parameters, refresh, page navigation, zoom, print, export) over a `WebView2`, so you don't hand-roll the
above:

```csharp
using ReportDesigner;
using ReportDesigner.WinForms;

var viewer = new ReportViewer { Dock = DockStyle.Fill, Engine = App.Engine };
myForm.Controls.Add(viewer);

var request = ReportRequest.FromFile("invoice.report.json");
request.Data["invoices"] = rows;
await viewer.LoadAsync(request);     // shows an auto-generated parameter dialog first, if the report declares any
```

`LoadAsync`'s dialog is built straight from `report.parameters` — text boxes, number/date pickers, checkboxes, and
combo/checked-list boxes for `values` or a query-backed `dynamicValues` list (cascading lists refresh as their
`dependsOn` parents change, the same convention `parameterOptions` already uses). `viewer.EditParametersAsync()`
reopens it later; `viewer.RefreshAsync()` re-renders without it. `viewer.ExportAsync("pdf" | "xlsx" | "docx" | "csv")`
prompts with a save dialog (or takes an explicit path); `viewer.PrintAsync()` opens WebView2's print dialog;
`viewer.Zoom` and `viewer.GoToPageAsync(n)` control zoom and page position. `RenderError` fires instead of throwing
out of a UI event when a render, print or export fails. Needs the Edge WebView2 Runtime (preinstalled on Windows
10/11; otherwise the [Evergreen installer](https://developer.microsoft.com/microsoft-edge/webview2/)). Targets
`net462` (classic WinForms, .NET Framework 4.6.2+) and `net6.0-windows`.

### Drop-in viewer control (WPF)

`dotnet add package ReportDesigner.Wpf` gives you `ReportDesigner.Wpf.ReportViewer`, the WPF equivalent of the
WinForms control above, with the same API:

```csharp
using ReportDesigner;
using ReportDesigner.Wpf;

var viewer = new ReportViewer { Engine = App.Engine };
myGrid.Children.Add(viewer);                      // or set as a XAML element's Content

var request = ReportRequest.FromFile("invoice.report.json");
request.Data["invoices"] = rows;
await viewer.LoadAsync(request);     // shows an auto-generated parameter window first, if the report declares any
```

Same `LoadAsync`/`EditParametersAsync`/`RefreshAsync`/`ExportAsync`/`PrintAsync`/`Zoom`/`GoToPageAsync`/`RenderError`
surface as the WinForms control. The parameter window uses a checkbox list in place of WinForms' `CheckedListBox`
(no WPF equivalent) and a plain validated text box in place of `NumericUpDown` (WPF has none built in) — otherwise
the same schema-driven form, including cascading `dynamicValues` lists. Call `viewer.Dispose()` when done with it
(also done automatically on `Unloaded`), since WPF does not dispose controls on its own. Same requirements and
target frameworks as the WinForms control.

## Windows Service, worker, console, Azure Functions

Same pattern: create the engine once (`IHostedService`, static, DI), render, write bytes to disk, email or blob storage.
Azure Functions (isolated worker, Linux or Windows): works as is; use a Premium/Dedicated or Linux Consumption plan with a
glibc-based image. For Docker use `mcr.microsoft.com/dotnet/aspnet:8.0` (Debian), not the Alpine variants.

## Troubleshooting

- `DllNotFoundException: rdnext` on .NET Framework: check `bin\x64\rdnext.dll` and `bin\x86\rdnext.dll` exist; with `packages.config` re-run package restore.
- Running tests with `dotnet test` on Linux/macOS: the package's `runtimes/<rid>/native` folder is used automatically.
- `BadImageFormatException`: a 32-bit process with only the x64 library; pick AnyCPU (prefer 64-bit) or x86 consistently.
