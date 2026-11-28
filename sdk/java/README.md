# dev.reportdesigner:reportdesigner (Java)

Render **ReportDesigner** reports to PDF, HTML, Excel and Word from Java, Kotlin or Scala: Spring Boot, Jakarta EE and desktop apps. The native Rust engine is called through JNA and is carried in the jar.

```xml
<dependency>
  <groupId>dev.reportdesigner</groupId>
  <artifactId>reportdesigner</artifactId>
  <version>0.4.5</version>
</dependency>
```
Java 8 or newer. Windows, Linux (x64, arm64) and macOS.

> Maven Central publishing is being set up. Until it is live, download `reportdesigner-<version>.jar` from the [GitHub releases](https://github.com/arifulalam/ReportDesigner/releases) and add it (plus `net.java.dev.jna:jna`) to your build. The coordinates may change to `io.github.arifulalam`.

## Quick start

The request is one JSON string; build it with the JSON library you already use:

```java
try (ReportEngine engine = new ReportEngine()) {          // keep one per application
    String request = json.writeValueAsString(Map.of(
        "report", json.readTree(Files.readAllBytes(Path.of("invoice.report.json"))),
        "parameters", Map.of("Region", "EU"),
        "data", Map.of("invoices", rows)));               // List<Map<String, Object>>
    byte[] pdf  = engine.renderPdf(request);
    String html = engine.renderHtml(request);
    byte[] xlsx = engine.renderXlsx(request);
    byte[] docx = engine.renderDocx(request);
}
```
Errors throw the unchecked `ReportException`.

## Data

Pass rows you already have in `data`, or register JDBC connections; the report's `@Name` query parameters are bound for you:

```java
JdbcDataSourceProvider sql = new JdbcDataSourceProvider()
    .register("main", () -> dataSource.getConnection());   // closed after each query: return it to your pool
ReportEngine engine = new ReportEngine(sql);
```

## Fonts

Built-in fonts cover Latin text. For other scripts (Bengali, Arabic, Hindi, CJK ...) add a font once at startup; text in the report then uses it, with automatic fallback between fonts:

```java
engine.addFont(Files.readAllBytes(Path.of("NotoSansBengali-Regular.ttf")), null);
```

## What you get

- **Real report features:** bands and groups, running totals and summaries, parameters, expressions, subreports, cross-tabs, charts, barcodes and QR codes, sparklines, images, conditional formatting, page headers and footers.
- **Four outputs from one definition:** HTML, PDF, Excel (.xlsx) and Word (.docx).
- **Real-world text:** embedded subset fonts, Bengali / Arabic / Indic shaping, right-to-left and mixed-direction lines, font fallback.
- **Nothing else to install:** no browser, no LibreOffice, no system fonts, no network access. The engine does not read files; you pass data in.
- **Identical output everywhere:** HTML and PDF are byte-for-byte the same in every language (verified against golden files in CI).
- **Visual designer:** reports are JSON files created in the ReportDesigner designer (runs in any browser), or written by hand.

## Framework guides

Spring Boot and Kotlin examples: <https://github.com/arifulalam/ReportDesigner/blob/main/docs/java.md>.


## Other languages

The same engine is available for [.NET](https://www.nuget.org/packages/ReportDesigner), [Node.js](https://www.npmjs.com/package/@syncmachine/reportdesigner), [Python](https://pypi.org/project/reportdesigner/), [Rust](https://crates.io/crates/reportdesigner), Java and PHP, and for any other language through a small C interface. Guides for each language and its frameworks: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>.

## Links

- Documentation: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>
- Source and issues: <https://github.com/arifulalam/ReportDesigner>
- Changelog: <https://github.com/arifulalam/ReportDesigner/blob/main/CHANGELOG.md>

## Licence

Apache-2.0. See `LICENSE`.
