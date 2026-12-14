# ReportDesigner Swing Viewer

A drop-in Swing report viewer for [**ReportDesigner**](https://github.com/arifulalam/ReportDesigner): page
navigation, zoom, print and export, plus an auto-generated parameter prompt dialog — over a JavaFX `WebView`
(hosted in a `JFXPanel`) that renders the same HTML every other host renders, so a report looks identical here,
in a browser, or in an exported PDF.

```xml
<dependency>
  <groupId>io.github.arifulalam</groupId>
  <artifactId>reportdesigner-viewer-swing</artifactId>
  <version>0.1.0</version>
</dependency>
```

JavaFX ships OS-specific artifacts, so this module only declares `javafx-controls`/`javafx-web`/`javafx-swing`
as `provided` — your own application adds the real, classified dependencies (`org.openjfx`'s own recommendation
for anything built on top of JavaFX):

```xml
<dependency><groupId>org.openjfx</groupId><artifactId>javafx-controls</artifactId><version>21.0.2</version><classifier>win</classifier></dependency>
<dependency><groupId>org.openjfx</groupId><artifactId>javafx-web</artifactId><version>21.0.2</version><classifier>win</classifier></dependency>
<dependency><groupId>org.openjfx</groupId><artifactId>javafx-swing</artifactId><version>21.0.2</version><classifier>win</classifier></dependency>
```
(classifier `win`, `mac`, `mac-aarch64`, `linux` or `linux-aarch64` — whichever matches where your app runs).

## Quick start

```java
import dev.reportdesigner.ReportEngine;
import dev.reportdesigner.viewer.ReportViewer;
import com.fasterxml.jackson.databind.node.ObjectNode;

ReportEngine engine = new ReportEngine();            // keep one for the whole application
ReportViewer viewer = new ReportViewer();
viewer.setEngine(engine);
myFrame.getContentPane().add(viewer, BorderLayout.CENTER);

ObjectNode request = viewer.newRequest(Files.readString(Path.of("invoice.report.json")));
request.putObject("parameters").put("Region", "EU");
request.putObject("data").set("invoices", mapper.valueToTree(rows));
viewer.load(request);
```

If `invoice.report.json` declares `parameters`, `load` shows a dialog built from that schema before rendering —
text fields, `JSpinner`-based number and date inputs, a checkbox, and a combo/checkbox list for a static
`values` list or a query-backed `dynamicValues` one (cascading lists refresh automatically as their `dependsOn`
parents change). Pass `load(request, false)` to skip it and render with whatever is already in `request`'s
`parameters` object.

Every method that touches the viewer (`load`, `refresh`, `editParameters`, `goToPage`, `print`, `export`)
returns a `CompletableFuture` and is meant to be called from the Swing event dispatch thread; internally it hops
to the JavaFX Application Thread for anything that touches the `WebView`, and back again for anything that
touches Swing. `addRenderErrorListener` reports a failure instead of it surfacing only as a buried exception.

## API

| Member | What it does |
|---|---|
| `setEngine`/`getEngine` | The `ReportEngine` to render, print-preview and export with. Set before `load`. |
| `load(request, promptForParameters = true)` | Prompts (if applicable) then renders; completes `false` if the dialog was cancelled. |
| `refresh()` | Re-renders the last request, e.g. after changing parameters yourself. |
| `editParameters()` | Reopens the parameter dialog, then re-renders on OK. |
| `goToPage(n)`, `getPageCount()`, `getCurrentPage()` | Page navigation. |
| `getZoom()`/`setZoom(value)` | 1.0 = 100%; also drives the toolbar's zoom picker. |
| `print()` | Shows the native print dialog, then prints the rendered report through it. |
| `export(format, path = null)` | `format` is `"pdf"`, `"xlsx"`, `"docx"` or `"csv"`; prompts with a save dialog when `path` is omitted. |
| `addRenderErrorListener`/`removeRenderErrorListener` | Reported instead of an exception escaping a UI callback when a render, print or export call fails. |

## Requirements

Java 11+ (JavaFX's minimum). No separate runtime install is needed beyond the `javafx-*` dependencies above —
unlike the WebView2-based .NET viewers, JavaFX bundles its own WebKit-based engine.
