package dev.reportdesigner;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Ready-made {@link ReportEngine.DataSourceProvider} for {@code rest} sources: an HTTP GET to a JSON endpoint
 * (stdlib only, via {@link HttpURLConnection} — no extra dependency).
 *
 * <pre>
 * RestDataSourceProvider rest = new RestDataSourceProvider().register("main", "https://api.example.com/");
 * try (ReportEngine e = new ReportEngine(rest)) { ... }
 * </pre>
 *
 * The report's {@code connection} names a registered entry (empty = the first one registered). {@code query} is a
 * path (joined to the base URL) or a full URL, with {@code @Name} tokens replaced by the URL-encoded value of the
 * report parameter of the same name (missing -> empty string). The response body must be JSON: either an array, or
 * an object with exactly one array-valued property (so {@code {"data": [...]}}-style envelopes work too).
 */
public final class RestDataSourceProvider implements ReportEngine.DataSourceProvider {

    /** Fetches the JSON body yourself (auth headers, another method, pagination, a mock in tests, ...). */
    public interface Fetch { String get(String url) throws IOException; }

    private final Map<String, Object> connections = new LinkedHashMap<String, Object>(); // value: String base URL, or a Fetch
    private int timeoutMillis = 60_000;

    /** Register a connection's base URL; {@code query} is joined onto it unless {@code query} is itself an absolute URL. */
    public synchronized RestDataSourceProvider register(String name, String baseUrl) {
        if (name == null || name.isEmpty() || baseUrl == null) throw new IllegalArgumentException("name and baseUrl are required");
        connections.put(name, baseUrl);
        return this;
    }

    /** Register a connection that fetches the JSON body itself: {@code url} is the resolved request URL (query already substituted). */
    public synchronized RestDataSourceProvider register(String name, Fetch fetch) {
        if (name == null || name.isEmpty() || fetch == null) throw new IllegalArgumentException("name and fetch are required");
        connections.put(name, fetch);
        return this;
    }

    public RestDataSourceProvider connectTimeoutMillis(int ms) { this.timeoutMillis = ms; return this; }

    @Override
    public String loadRowsJson(String dataSourceJson, String paramsJson) throws Exception {
        Map<String, Object> ds = asObject(JdbcDataSourceProvider.Json.parse(dataSourceJson));
        Map<String, Object> params = asObject(JdbcDataSourceProvider.Json.parse(paramsJson));
        String name = str(ds.get("name")), type = str(ds.get("type"));
        if (!"rest".equals(type)) throw new IllegalArgumentException("RestDataSourceProvider handles only \"rest\" sources, not \"" + type + "\" (source \"" + name + "\")");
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
        String path = substitute(query, params);
        String body = conn instanceof Fetch ? ((Fetch) conn).get(path) : get(join((String) conn, path));
        return rowsOf(JdbcDataSourceProvider.Json.parse(body), name);
    }

    private String get(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod("GET");
        c.setConnectTimeout(timeoutMillis);
        c.setReadTimeout(timeoutMillis);
        c.setRequestProperty("Accept", "application/json");
        int status = c.getResponseCode();
        InputStream in = status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream();
        String text = in == null ? "" : readAll(in);
        if (status < 200 || status >= 300) throw new IOException("GET " + url + ": HTTP " + status);
        return text;
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
        return out.toString("UTF-8");
    }

    private static String join(String base, String path) {
        if (path.isEmpty()) return base;
        if (path.startsWith("http://") || path.startsWith("https://")) return path;
        String b = base.endsWith("/") ? base.substring(0, base.length() - 1) : base;
        String p = path.startsWith("/") ? path.substring(1) : path;
        return b + "/" + p;
    }

    @SuppressWarnings("unchecked")
    private static String rowsOf(Object body, String source) {
        if (body instanceof List) return JdbcDataSourceProvider.Json.write(body);
        if (body instanceof Map) {
            List<Object> found = null;
            for (Object v : ((Map<String, Object>) body).values()) {
                if (v instanceof List) {
                    if (found != null) throw new IllegalStateException("source \"" + source + "\": REST response is a JSON object with more than one array property; return the array directly or narrow it to one");
                    found = (List<Object>) v;
                }
            }
            if (found == null) throw new IllegalStateException("source \"" + source + "\": REST response is a JSON object with no array property");
            return JdbcDataSourceProvider.Json.write(found);
        }
        throw new IllegalStateException("source \"" + source + "\": REST response is not a JSON array");
    }

    /** Replaces {@code @Name} (outside quoted strings) with the URL-encoded value of {@code params[Name]} (missing/null -> ""). */
    public static String substitute(String text, Map<String, Object> params) {
        StringBuilder out = new StringBuilder();
        int i = 0, n = text.length();
        while (i < n) {
            char c = text.charAt(i);
            if (c == '\'' || c == '"') {
                int j = i + 1;
                while (j < n && text.charAt(j) != c) j++;
                int e = Math.min(j + 1, n);
                out.append(text, i, e); i = e;
            } else if (c == '@' && i + 1 < n && isStart(text.charAt(i + 1)) && !(i > 0 && (text.charAt(i - 1) == '@' || isWord(text.charAt(i - 1))))) {
                int j = i + 1;
                while (j < n && isWord(text.charAt(j))) j++;
                String name = text.substring(i + 1, j);
                Object v = params.get(name);
                out.append(v == null ? "" : percentEncode(v.toString()));
                i = j;
            } else { out.append(c); i++; }
        }
        return out.toString();
    }

    private static String percentEncode(String s) {
        StringBuilder out = new StringBuilder();
        byte[] bytes = s.getBytes(StandardCharsets.UTF_8);
        for (byte bb : bytes) {
            int b = bb & 0xFF;
            if ((b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') || b == '-' || b == '_' || b == '.' || b == '~') {
                out.append((char) b);
            } else {
                out.append('%').append(String.format("%02X", b));
            }
        }
        return out.toString();
    }

    private static boolean isStart(char c) { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_'; }
    private static boolean isWord(char c) { return isStart(c) || (c >= '0' && c <= '9'); }
    private static String str(Object o) { return o instanceof String ? (String) o : ""; }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asObject(Object o) {
        if (o instanceof Map) return (Map<String, Object>) o;
        throw new IllegalArgumentException("expected a JSON object");
    }
}
