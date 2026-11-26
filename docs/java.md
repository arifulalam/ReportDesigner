# Java, Kotlin, Scala (JVM)

Library `dev.reportdesigner:reportdesigner` (Java 8+; the snippets below use Java 11+ conveniences such as `Path.of` and `Map.of`). It uses **JNA** to call the native library, which the jar carries for
Windows, Linux x64/arm64 and macOS; no JNI build step.

```xml
<dependency>
  <groupId>dev.reportdesigner</groupId>
  <artifactId>reportdesigner</artifactId>
  <version>0.3.0</version>
</dependency>
```
```kotlin
implementation("dev.reportdesigner:reportdesigner:0.3.0")      // Gradle (Kotlin DSL)
```
Maven Central publication is pending; until then download the jar from the GitHub release and install it
(`mvn install:install-file ...`) or add it as a file dependency. The Maven coordinates may change to `io.github.arifulalam`
when the namespace is verified; check the release notes.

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

## Troubleshooting

- `UnsatisfiedLinkError: Unable to load library 'rdnext'`: unsupported OS/arch, or musl (Alpine). Use `eclipse-temurin` Debian/Ubuntu images; point at your own build with `-Drdnext.lib=/path/librdnext.so` or `RDNEXT_LIB`.
- Open the engine once; closing it frees the native handle.
