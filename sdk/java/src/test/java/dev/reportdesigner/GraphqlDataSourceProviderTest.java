package dev.reportdesigner;

import static org.junit.jupiter.api.Assertions.*;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class GraphqlDataSourceProviderTest {
    private static void eq(Object got, Object want, String m) { assertEquals(want, got, m); }

    private HttpServer server;
    private final List<String> requestBodies = new ArrayList<String>();

    private String start(HttpHandler handler) throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String body = readAll(exchange.getRequestBody());
            synchronized (requestBodies) { requestBodies.add(body); }
            handler.handle(exchange);
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/";
    }

    private static String readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
        return out.toString("UTF-8");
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
    void sendsVariablesAndReturnsTheSingleListField() throws Exception {
        String base = start((ex) -> respond(ex, 200, "{\"data\":{\"people\":[{\"Name\":\"Ada\"},{\"Name\":\"Linus\"}]}}"));
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("main", base);
        String json = p.loadRowsJson(
            "{\"name\":\"q\",\"type\":\"graphql\",\"query\":\"query($Region: String) { people(region: $Region) { Name } }\"}",
            "{\"Region\":\"EU\"}");
        eq(json, "[{\"Name\":\"Ada\"},{\"Name\":\"Linus\"}]", "rows json");
        synchronized (requestBodies) {
            eq(requestBodies.size(), 1, "one request");
            assertTrue(requestBodies.get(0).contains("\"Region\":\"EU\""), "variables in body: " + requestBodies.get(0));
            assertTrue(requestBodies.get(0).contains("people(region: $Region)"), "query text in body");
        }
    }

    @Test
    void unwrapsARelayStyleNodesWrapper() throws Exception {
        String base = start((ex) -> respond(ex, 200, "{\"data\":{\"people\":{\"nodes\":[{\"Name\":\"Ada\"}]}}}"));
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("main", base);
        String json = p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\",\"query\":\"x\"}", "{}");
        eq(json, "[{\"Name\":\"Ada\"}]", "unwrapped rows");
    }

    @Test
    void surfacesGraphqlErrors() throws Exception {
        String base = start((ex) -> respond(ex, 200, "{\"errors\":[{\"message\":\"bad field\"}]}"));
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("main", base);
        try {
            p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\",\"query\":\"x\"}", "{}");
            fail("no exception");
        } catch (IllegalStateException e) {
            eq(e.getMessage().contains("bad field"), true, "message in error: " + e.getMessage());
        }
    }

    @Test
    void reportsHttpErrorsClearly() throws Exception {
        String base = start((ex) -> respond(ex, 500, "{\"error\":\"boom\"}"));
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("main", base);
        try {
            p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\",\"query\":\"x\"}", "{}");
            fail("no exception");
        } catch (java.io.IOException e) {
            eq(e.getMessage().contains("HTTP 500"), true, "status in message");
        }
    }

    @Test
    void errorsForUnknownConnectionNonGraphqlSourceAndMissingQuery() throws Exception {
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("main", "http://127.0.0.1:1/");
        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\",\"connection\":\"zzz\",\"query\":\"x\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("\"zzz\" is not registered") && e.getMessage().contains("main"), true, "unknown connection"); }
        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("only \"graphql\""), true, "non-graphql source"); }
        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("has no query"), true, "missing query"); }
    }

    @Test
    void requiresDataToHaveExactlyOneField() throws Exception {
        String base = start((ex) -> respond(ex, 200, "{\"data\":{\"a\":1,\"b\":2}}"));
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("main", base);
        try {
            p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\",\"query\":\"x\"}", "{}");
            fail("no exception");
        } catch (IllegalStateException e) {
            eq(e.getMessage().contains("exactly one field") && e.getMessage().contains("has 2"), true, "message: " + e.getMessage());
        }
    }

    @Test
    void supportsACustomFetchFunction() throws Exception {
        GraphqlDataSourceProvider p = new GraphqlDataSourceProvider().register("x",
            (GraphqlDataSourceProvider.Fetch) bodyJson -> "{\"data\":{\"people\":[{\"body\":" + bodyJson + "}]}}");
        String json = p.loadRowsJson("{\"name\":\"q\",\"type\":\"graphql\",\"query\":\"x\"}", "{\"Region\":\"US\"}");
        assertTrue(json.contains("\"Region\":\"US\""), "custom fetch result: " + json);
    }
}
