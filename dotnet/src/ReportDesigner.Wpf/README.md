# ReportDesigner.Wpf

A drop-in WPF viewer control for [**ReportDesigner**](https://github.com/arifulalam/ReportDesigner): page
navigation, zoom, print and export, plus an auto-generated parameter prompt window — over a `WebView2` that renders
the same HTML every other host renders, so a report looks identical here, in a browser, or in an exported PDF.

```
dotnet add package ReportDesigner.Wpf
```

## Quick start

```csharp
using ReportDesigner;
using ReportDesigner.Wpf;

using var engine = new ReportEngine();                      // keep one for the whole application

var viewer = new ReportViewer { Engine = engine };
myGrid.Children.Add(viewer);                                 // or set as a XAML element's Content

var request = ReportRequest.FromFile("invoice.report.json").Param("Region", "EU");
request.Data["invoices"] = rows;                             // IEnumerable<IDictionary<string, object?>>
await viewer.LoadAsync(request);
```

If `invoice.report.json` declares `parameters`, `LoadAsync` shows a window built from that schema before
rendering — text boxes, number/date inputs, checkboxes, and a combo/checkbox list for a static `values` list or a
query-backed `dynamicValues` one (cascading lists refresh automatically as their `dependsOn` parents change). Pass
`promptForParameters: false` to skip it and render with whatever is already in `request.Parameters`.

Since WPF has no built-in numeric up/down control, range/number/currency parameters use a plain, validated text box
instead of a spinner. Call `viewer.Dispose()` when you're done with it (also done automatically on `Unloaded`),
since WPF does not dispose controls on its own — `WebView2` holds a native browser process underneath.

## API

| Member | What it does |
|---|---|
| `Engine` | The `ReportEngine` to render, print-preview and export with. Set before `LoadAsync`. |
| `LoadAsync(request, promptForParameters = true)` | Prompts (if applicable) then renders; returns `false` if the window was cancelled. |
| `RefreshAsync()` | Re-renders the last request, e.g. after changing parameters yourself. |
| `EditParametersAsync()` | Reopens the parameter window, then re-renders on OK. |
| `GoToPageAsync(n)`, `PageCount`, `CurrentPage` | Page navigation. |
| `Zoom` | 1.0 = 100%; also drives the toolbar's zoom picker. |
| `PrintAsync()` | Opens WebView2's print dialog for the rendered report. |
| `ExportAsync(format, path = null)` | `format` is `"pdf"`, `"xlsx"`, `"docx"` or `"csv"`; prompts with a save dialog when `path` is omitted. |
| `RenderError` | Raised instead of throwing out of a UI event when a render, print or export call fails. |
| `Dispose()` | Releases the underlying `WebView2` and any temp file; called automatically on `Unloaded`. |

## Requirements

The [Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) — preinstalled on Windows
10/11 since 2022; older systems need the Evergreen installer. Targets `net462` (classic WPF projects, .NET
Framework 4.6.2 and later) and `net6.0-windows`.
