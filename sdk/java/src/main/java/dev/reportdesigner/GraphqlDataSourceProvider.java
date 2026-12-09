package dev.reportdesigner;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Ready-made {@link ReportEngine.DataSourceProvider} for {@code graphql} sources: a POST of
 * {@code {"query": ..., "variables": ...}} to a GraphQL endpoint (stdlib only, via {@link HttpURLConnection} — no
 * extra dependency).
 *
 * <pre>
 * GraphqlDataSourceProvider gql = new GraphqlDataSourceProvider().register("main", "https://api.example.com/graphql");
 * try (ReportEngine e = new ReportEngine(gql)) { ... }
 * </pre>
 *
 * The report's {@code connection} names a registered entry (empty = the first one registered). {@code query} is
 * the GraphQL query text itself (not a URL). Report parameters are sent as GraphQL {@code variables}, matched by
 * name — the query declares which ones it wants ({@code query($Region: String) { ... }}); parameters the query
 * doesn't reference are simply ignored by the server. The response must be {@code {"data": {...}}} with no (or an
 * empty) top-level {@code errors} array; {@code data} must have exactly one field (the query's result), which must
 * be an array, or an object with exactly one array-valued property (one level deep, for Relay-style
 * {@code {"people": {"nodes": [...]}}} wrappers).
 */
public final class GraphqlDataSourceProvider implements ReportEngine.DataSourceProvider {

    /** Sends the request yourself (auth headers, a mock in tests, ...); {@code bodyJson} is {@code {query, variables}}. */
    public interface Fetch { String post(String bodyJson) throws IOException; }

    private final Map<String, Object> connections = new LinkedHashMap<String, Object>(); // value: String endpoint URL, or a Fetch
    private int timeoutMillis = 60_000;

    /** Register a connection's endpoint URL. */
    public synchronized GraphqlDataSourceProvider register(String name, String endpointUrl) {
        if (name == null || name.isEmpty() || endpointUrl == null) throw new IllegalArgumentException("name and endpointUrl are required");
        connections.put(name, endpointUrl);
        return this;
    }

    /** Register a connection that sends the request itself. */
    public synchronized GraphqlDataSourceProvider register(String name, Fetch fetch) {
        if (name == null || name.isEmpty() || fetch == null) throw new IllegalArgumentException("name and fetch are required");
        connections.put(name, fetch);
        return this;
    }

    public GraphqlDataSourceProvider connectTimeoutMillis(int ms) { this.timeoutMillis = ms; return this; }

    @Override
    public String loadRowsJson(String dataSourceJson, String paramsJson) throws Exception {
        Map<String, Object> ds = asObject(JdbcDataSourceProvider.Json.parse(dataSourceJson));
        Object paramsObj = JdbcDataSourceProvider.Json.parse(paramsJson);
        String name = str(ds.get("name")), type = str(ds.get("type"));
        if (!"graphql".equals(type)) throw new IllegalArgumentException("GraphqlDataSourceProvider handles only \"graphql\" sources, not \"" + type + "\" (source \"" + name + "\")");
        Object conn;
        String key;
        synchronized (this) {
            if (connections.isEmpty()) throw new IllegalStateException("no connection registered");
            String c = str(ds.get("connection"));
            key = c.isEmpty() ? connections.keySet().iterator().next() : c;
            conn = connections.get(key);
            if (conn == null) throw new IllegalArgumentException("connection \"" + key + "\" is not registered (source \"" + name + "\"); registered: " + String.join(", ", connections.keySet()));
        }
        String query = str(ds.get("query"));
        if (query.isEmpty()) throw new IllegalArgumentException("source \"" + name + "\" has no query");
        Map<String, Object> requestBody = new LinkedHashMap<String, Object>();
        requestBody.put("query", query);
        requestBody.put("variables", paramsObj);
        String bodyJson = JdbcDataSourceProvider.Json.write(requestBody);
        String responseJson = conn instanceof Fetch ? ((Fetch) conn).post(bodyJson) : post((String) conn, bodyJson);
        return dataOf(JdbcDataSourceProvider.Json.parse(responseJson), name);
    }

    private String post(String url, String bodyJson) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod("POST");
        c.setConnectTimeout(timeoutMillis);
        c.setReadTimeout(timeoutMillis);
        c.setRequestProperty("Accept", "application/json");
        c.setRequestProperty("Content-Type", "application/json");
        c.setDoOutput(true);
        byte[] bytes = bodyJson.getBytes(StandardCharsets.UTF_8);
        try (OutputStream out = c.getOutputStream()) { out.write(bytes); }
        int status = c.getResponseCode();
        InputStream in = status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream();
        String text = in == null ? "" : readAll(in);
        if (status < 200 || status >= 300) throw new IOException("POST " + url + ": HTTP " + status);
        return text;
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
        return out.toString("UTF-8");
    }

    @SuppressWarnings("unchecked")
    private static String dataOf(Object body, String source) {
        if (!(body instanceof Map)) throw new IllegalStateException("source \"" + source + "\": GraphQL response is not a JSON object");
        Map<String, Object> obj = (Map<String, Object>) body;
        Object errors = obj.get("errors");
        if (errors instanceof List && !((List<Object>) errors).isEmpty()) {
            List<Object> errList = (List<Object>) errors;
            Object first = errList.get(0);
            String message = "(no message)";
            if (first instanceof Map && ((Map<String, Object>) first).get("message") instanceof String) {
                message = (String) ((Map<String, Object>) first).get("message");
            }
            throw new IllegalStateException("source \"" + source + "\": GraphQL errors (" + errList.size() + "): " + message);
        }
        if (!obj.containsKey("data")) throw new IllegalStateException("source \"" + source + "\": GraphQL response has no \"data\"");
        Object data = obj.get("data");
        if (data == null) throw new IllegalStateException("source \"" + source + "\": GraphQL response's \"data\" is null");
        if (!(data instanceof Map)) throw new IllegalStateException("source \"" + source + "\": GraphQL response's \"data\" is not a JSON object");
        Map<String, Object> dataObj = (Map<String, Object>) data;
        if (dataObj.size() != 1) throw new IllegalStateException("source \"" + source + "\": GraphQL response's \"data\" must have exactly one field (the query's result), has " + dataObj.size());
        Object value = dataObj.values().iterator().next();
        return JdbcDataSourceProvider.Json.write(unwrapRows(value, source));
    }

    @SuppressWarnings("unchecked")
    private static List<Object> unwrapRows(Object value, String source) {
        if (value instanceof List) return (List<Object>) value;
        if (value instanceof Map) {
            List<Object> found = null;
            for (Object v : ((Map<String, Object>) value).values()) {
                if (v instanceof List) {
                    if (found != null) throw new IllegalStateException("source \"" + source + "\": GraphQL query result has more than one array property; narrow the query to one list field");
                    found = (List<Object>) v;
                }
            }
            if (found == null) throw new IllegalStateException("source \"" + source + "\": GraphQL query result has no array property");
            return found;
        }
        throw new IllegalStateException("source \"" + source + "\": GraphQL query result is not a list");
    }

    private static String str(Object o) { return o instanceof String ? (String) o : ""; }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asObject(Object o) {
        if (o instanceof Map) return (Map<String, Object>) o;
        throw new IllegalArgumentException("expected a JSON object");
    }
}
