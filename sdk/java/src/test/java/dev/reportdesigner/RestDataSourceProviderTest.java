package dev.reportdesigner;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class RestDataSourceProviderTest {
    private static void eq(Object got, Object want, String m) { assertEquals(want, got, m); }

    private HttpServer server;
    private final List<String> requestedPaths = new ArrayList<String>();

    private String start(HttpHandler handler) throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            synchronized (requestedPaths) { requestedPaths.add(exchange.getRequestURI().toString()); }
            handler.handle(exchange);
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/";
    }

    private static void respond(HttpExchange ex, int status, String body) throws java.io.IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().add("Content-Type", "application/json");
        ex.sendResponseHeaders(status, b.length);
        try (java.io.OutputStream os = ex.getResponseBody()) { os.write(b); }
    }

    @AfterEach
    void stop() { if (server != null) server.stop(0); }

    @Test
    void substituteSkipsQuotedStringsAndUrlEncodes() {
        String t = RestDataSourceProviderTest.class.getSimpleName(); // keep imports tidy
        assertNotNull(t);
        java.util.Map<String, Object> params = new java.util.HashMap<String, Object>();
        params.put("Region", "E U/x");
        String out = RestDataSourceProvider.substitute("'@no' customers/@Region?x=@Missing", params);
        eq(out, "'@no' customers/E%20U%2Fx?x=", "substitute");
    }

    @Test
    void bindsReportParametersIntoTheUrlAndReturnsRows() throws Exception {
        String base = start((ex) -> respond(ex, 200, "[{\"Name\":\"Ada\"},{\"Name\":\"Linus\"}]"));
        RestDataSourceProvider p = new RestDataSourceProvider().register("main", base);
        String json = p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\",\"query\":\"customers/@Region\"}", "{\"Region\":\"EU\"}");
        eq(json, "[{\"Name\":\"Ada\"},{\"Name\":\"Linus\"}]", "rows json");
        synchronized (requestedPaths) { eq(requestedPaths, Arrays.asList("/customers/EU"), "requested path"); }
    }

    @Test
    void unwrapsASingleArrayProperty() throws Exception {
        String base = start((ex) -> respond(ex, 200, "{\"data\":[{\"Name\":\"Ada\"}],\"meta\":{\"n\":1}}"));
        RestDataSourceProvider p = new RestDataSourceProvider().register("main", base);
        String json = p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\",\"query\":\"x\"}", "{}");
        eq(json, "[{\"Name\":\"Ada\"}]", "unwrapped rows");
    }

    @Test
    void reportsHttpErrorsClearly() throws Exception {
        String base = start((ex) -> respond(ex, 500, "{\"error\":\"boom\"}"));
        RestDataSourceProvider p = new RestDataSourceProvider().register("main", base);
        try {
            p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\",\"query\":\"x\"}", "{}");
            fail("no exception");
        } catch (java.io.IOException e) {
            eq(e.getMessage().contains("HTTP 500"), true, "status in message");
        }
    }

    @Test
    void errorsForUnknownConnectionAndNonRestSource() throws Exception {
        RestDataSourceProvider p = new RestDataSourceProvider().register("main", "http://127.0.0.1:1/");
        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\",\"connection\":\"zzz\",\"query\":\"x\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("\"zzz\" is not registered") && e.getMessage().contains("main"), true, "unknown connection"); }
        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"sql\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("only \"rest\""), true, "non-rest source"); }
    }

    @Test
    void supportsACustomFetchFunction() throws Exception {
        RestDataSourceProvider p = new RestDataSourceProvider().register("x",
            (RestDataSourceProvider.Fetch) url -> "[{\"url\":\"" + url + "\"}]");
        String json = p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\",\"query\":\"customers/@Region\"}", "{\"Region\":\"US\"}");
        eq(json, "[{\"url\":\"customers/US\"}]", "custom fetch result");
    }
}
