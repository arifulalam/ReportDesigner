# Java, Kotlin, Scala (JVM)

Library `io.github.arifulalam:reportdesigner` (Java 8+; the snippets below use Java 11+ conveniences such as `Path.of` and `Map.of`). It uses **JNA** to call the native library, which the jar carries for
Windows, Linux x64/arm64 and macOS; no JNI build step.

```xml
<dependency>
  <groupId>io.github.arifulalam</groupId>
  <artifactId>reportdesigner</artifactId>
  <version>0.4.6</version>
</dependency>
```
```kotlin
implementation("io.github.arifulalam:reportdesigner:0.4.6")      // Gradle (Kotlin DSL)
```
Published on Maven Central. The Java packages inside the jar are still `dev.reportdesigner` (`import dev.reportdesigner.ReportEngine;`); only the Maven group id is `io.github.arifulalam`.

## Minimal use

The request is one JSON string. Build it with whatever JSON library you already use (Jackson shown):

```java
import dev.reportdesigner.ReportEngine;
import com.fasterxml.jackson.databind.ObjectMapper;

ObjectMapper json = new ObjectMapper();
Map<String, Object> request = new LinkedHashMap<>();
request.put("report", json.readTree(Files.readAllBytes(Path.of("invoice.report.json"))));
request.put("parameters", Map.of("Region", "EU", "MinAmount", 500));
request.put("data", Map.of("invoices", rows));              // List<Map<String, Object>>
request.put("now", "2026-11-26T09:00:00Z");                 // optional, for reproducible output

try (ReportEngine engine = new ReportEngine()) {            // keep one per application
    byte[] pdf  = engine.renderPdf(json.writeValueAsString(request));
    String html = engine.renderHtml(json.writeValueAsString(request));
    byte[] xlsx = engine.renderXlsx(json.writeValueAsString(request));
    byte[] docx = engine.renderDocx(json.writeValueAsString(request));
    Files.write(Path.of("invoice.pdf"), pdf);
}
```
Dates in rows: write them as ISO-8601 strings (Jackson's `JavaTimeModule` with `WRITE_DATES_AS_TIMESTAMPS` disabled).
Errors throw `ReportException` (unchecked) with the engine's message.

## Data from a database (JDBC)

```java
JdbcDataSourceProvider sql = new JdbcDataSourceProvider()
    .register("main",  () -> DriverManager.getConnection("jdbc:sqlserver://db;databaseName=Sales;encrypt=true", user, pass))
    .register("local", () -> DriverManager.getConnection("jdbc:sqlite:cache.db"));      // needs a SQLite JDBC driver on the classpath
ReportEngine engine = new ReportEngine(sql);
```
The factory is called per query and the connection is closed afterwards: return one from your pool
(`() -> dataSource.getConnection()`) and closing it returns it to the pool. The report's `connection` picks the entry
(empty = the first); `@Name` in the query binds the report parameter `Name`.
Or pass rows you already have in `data`. A custom callback implements `ReportEngine.DataSourceProvider`
(`String loadRowsJson(String dataSourceJson, String paramsJson)`, returning a JSON array).

Ready-made REST source (stdlib only, via `HttpURLConnection` — no extra dependency):

```java
RestDataSourceProvider rest = new RestDataSourceProvider().register("main", "https://api.example.com/");
ReportEngine engine = new ReportEngine(rest);
```
`query` is a path joined onto the base URL (or a full URL), with `@Name` tokens replaced by the URL-encoded report
parameter `Name` (missing -> empty string). The response body must be JSON: an array, or an object with exactly one
array-valued property (so `{"data": [...]}` works too). Register `.register("main", url -> json)` (a
`RestDataSourceProvider.Fetch`) instead of a URL for auth headers, another method, pagination, or a mock in tests.

Ready-made GraphQL source (stdlib only, via `HttpURLConnection` — no extra dependency):

```java
GraphqlDataSourceProvider gql = new GraphqlDataSourceProvider().register("main", "https://api.example.com/graphql");
ReportEngine engine = new ReportEngine(gql);
```
`query` is the GraphQL query text itself (not a URL); report parameters are sent as GraphQL `variables`, matched by
name. The response must be `{"data": {...}}` with no (or an empty) top-level `errors` array; `data` must have
exactly one field (the query's result), which must be an array, or an object with exactly one array-valued property
(one level deep, for Relay-style `{"people": {"nodes": [...]}}` wrappers). Register
`.register("main", bodyJson -> responseJson)` (a `GraphqlDataSourceProvider.Fetch`) instead of a URL for auth
headers or a mock in tests.

## Fonts

```java
engine.addFont(Files.readAllBytes(Path.of("fonts/NotoSansBengali-Regular.ttf")), null);   // family read from the font
engine.addFont(Files.readAllBytes(Path.of("fonts/NotoSans-Regular.ttf")), null);
```
From a classpath resource: `getClass().getResourceAsStream("/fonts/NotoSans-Regular.ttf").readAllBytes()`.

## Spring Boot

```java
@Configuration
class ReportConfig {
    @Bean(destroyMethod = "close")
    ReportEngine reportEngine(DataSource dataSource) throws IOException {
        ReportEngine engine = new ReportEngine(new JdbcDataSourceProvider().register("main", dataSource::getConnection));
        engine.addFont(new ClassPathResource("fonts/NotoSansBengali-Regular.ttf").getContentAsByteArray(), null);
        return engine;
    }
}

@RestController
class InvoiceController {
    private final ReportEngine engine;
    private final ObjectMapper json;
    private final InvoiceRepository invoices;
    // constructor injection omitted

    @GetMapping(value = "/invoice.pdf", produces = MediaType.APPLICATION_PDF_VALUE)
    ResponseEntity<byte[]> pdf(@RequestParam(defaultValue = "") String region) throws Exception {
        Map<String, Object> request = Map.of(
            "report", json.readTree(new ClassPathResource("reports/invoice.report.json").getInputStream()),
            "parameters", Map.of("Region", region),
            "data", Map.of("invoices", invoices.rowsFor(region)));                // JPA: map entities to List<Map<String, Object>>
        byte[] pdf = engine.renderPdf(json.writeValueAsString(request));
        return ResponseEntity.ok()
            .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"invoice.pdf\"")
            .body(pdf);
    }
}
```
Excel: `produces = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"`.
Reports are CPU-bound: with WebFlux wrap the call in `Mono.fromCallable(...).subscribeOn(Schedulers.boundedElastic())`.
Cache the parsed report definition (`JsonNode`) in a field instead of re-reading it per request.
GraalVM native-image: JNA needs reachability metadata; use a normal JVM.

## Jakarta Servlet / JSP / plain Tomcat

```java
@WebServlet("/invoice.pdf")
public class InvoiceServlet extends HttpServlet {
    @Override protected void doGet(HttpServletRequest req, HttpServletResponse resp) throws IOException {
        byte[] pdf = ReportHolder.ENGINE.renderPdf(buildRequestJson(req.getParameter("region")));
        resp.setContentType("application/pdf");
        resp.setHeader("Content-Disposition", "inline; filename=\"invoice.pdf\"");
        resp.setContentLength(pdf.length);
        resp.getOutputStream().write(pdf);
    }
}
```
Create the engine in a `ServletContextListener` (`contextInitialized` / `contextDestroyed` → `close()`), not per request.

## Quarkus, Micronaut, Jakarta EE

Produce the engine from a CDI producer / `@Factory` bean (`@Produces @ApplicationScoped ReportEngine`, with a `@Disposes`
method calling `close()`) and inject it where you render. Return `byte[]` with `@Produces("application/pdf")` (JAX-RS) or
`HttpResponse.ok(pdf).contentType("application/pdf")` (Micronaut). Use the JVM mode: JNA does not work in native images
without extra configuration.

## Android

Not supported (no Android native library is built). Render on a server and download the PDF.

## Desktop: Swing viewer control

`reportdesigner-viewer-swing` gives you `dev.reportdesigner.viewer.ReportViewer`, a `JPanel` with a toolbar
(parameters, refresh, page navigation, zoom, print, export) over a JavaFX `WebView` hosted in a `JFXPanel`, so you
don't hand-roll a `loadContent`/`executeScript` bridge yourself:

```java
import dev.reportdesigner.ReportEngine;
import dev.reportdesigner.viewer.ReportViewer;

ReportEngine engine = new ReportEngine();
ReportViewer viewer = new ReportViewer();
viewer.setEngine(engine);
myFrame.getContentPane().add(viewer, BorderLayout.CENTER);

ObjectNode request = viewer.newRequest(Files.readString(Path.of("invoice.report.json")));
request.putObject("data").set("invoices", mapper.valueToTree(rows));
viewer.load(request);     // shows an auto-generated parameter dialog first, if the report declares any
```

`load`'s dialog is built straight from `report.parameters` — text fields, `JSpinner`-based number/date inputs, a
checkbox, and a combo/checkbox list for `values` or a query-backed `dynamicValues` list (cascading lists refresh
as their `dependsOn` parents change, the same convention `parameterOptions` already uses). `viewer.editParameters()`
reopens it later; `viewer.refresh()` re-renders without it. `viewer.export("pdf" | "xlsx" | "docx" | "csv")` prompts
with a save dialog (or takes an explicit path); `viewer.print()` opens the native print dialog; `viewer.setZoom(...)`
and `viewer.goToPage(n)` control zoom and page position. Every such method returns a `CompletableFuture` and must be
called from the Swing event dispatch thread. `addRenderErrorListener` reports a failure instead of it surfacing
only as a buried exception. Needs the `javafx-controls`/`javafx-web`/`javafx-swing` modules on the classpath, added
by your own application with the classifier matching your target OS (`win`/`mac`/`mac-aarch64`/`linux`/
`linux-aarch64`) — see the module's README. Targets Java 11+.

## Troubleshooting

- `UnsatisfiedLinkError: Unable to load library 'rdnext'`: unsupported OS/arch, or musl (Alpine). Use `eclipse-temurin` Debian/Ubuntu images; point at your own build with `-Drdnext.lib=/path/librdnext.so` or `RDNEXT_LIB`.
- Open the engine once; closing it frees the native handle.
