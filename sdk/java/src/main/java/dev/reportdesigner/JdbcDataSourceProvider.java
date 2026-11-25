package dev.reportdesigner;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Ready-made {@link ReportEngine.DataSourceProvider} for {@code sql} sources on JDBC (SQL Server, SQLite, anything with a driver).
 *
 * <pre>
 * JdbcDataSourceProvider sql = new JdbcDataSourceProvider()
 *     .register("main", () -&gt; DriverManager.getConnection("jdbc:sqlite:sales.db"));
 * try (ReportEngine e = new ReportEngine(sql)) { ... }
 * </pre>
 *
 * The report's {@code connection} names a registered entry (empty = the first one registered). {@code @Name} tokens in the
 * query are bound from the report parameters of the same name (missing = NULL); quoted strings, "identifiers", [identifiers]
 * and comments are left alone. A connection is opened and closed per query; use a pooled DataSource inside the factory if needed.
 * No JSON library is required.
 */
public final class JdbcDataSourceProvider implements ReportEngine.DataSourceProvider {

    /** Opens a connection; the provider closes it after the query. */
    public interface ConnectionFactory { Connection open() throws SQLException; }

    private final Map<String, ConnectionFactory> connections = new LinkedHashMap<String, ConnectionFactory>();
    private int timeoutSeconds = 60;

    /** The first registered connection is the default. */
    public synchronized JdbcDataSourceProvider register(String name, ConnectionFactory factory) {
        if (name == null || name.isEmpty() || factory == null) throw new IllegalArgumentException("name and factory are required");
        connections.put(name, factory);
        return this;
    }

    public JdbcDataSourceProvider commandTimeoutSeconds(int seconds) { this.timeoutSeconds = seconds; return this; }

    @Override
    public String loadRowsJson(String dataSourceJson, String paramsJson) throws Exception {
        Map<String, Object> ds = asObject(Json.parse(dataSourceJson));
        Map<String, Object> params = asObject(Json.parse(paramsJson));
        String name = str(ds.get("name")), type = str(ds.get("type"));
        if (!"sql".equals(type)) throw new IllegalArgumentException("JdbcDataSourceProvider handles only \"sql\" sources, not \"" + type + "\" (source \"" + name + "\")");
        ConnectionFactory factory;
        String key;
        synchronized (this) {
            if (connections.isEmpty()) throw new IllegalStateException("no connection registered");
            String c = str(ds.get("connection"));
            key = c.isEmpty() ? connections.keySet().iterator().next() : c;
            factory = connections.get(key);
            if (factory == null) throw new IllegalArgumentException("connection \"" + key + "\" is not registered (source \"" + name + "\"); registered: " + String.join(", ", connections.keySet()));
        }
        String query = str(ds.get("query"));
        if (query.isEmpty()) throw new IllegalArgumentException("source \"" + name + "\" has no query");
        List<String> names = new ArrayList<String>();
        String text = bindNamed(query, names);
        try (Connection cx = factory.open(); PreparedStatement st = cx.prepareStatement(text)) {
            if (timeoutSeconds > 0) st.setQueryTimeout(timeoutSeconds);
            for (int i = 0; i < names.size(); i++) {
                Object v = params.get(names.get(i));
                if (v == null) st.setObject(i + 1, null);
                else if (v instanceof Boolean) st.setInt(i + 1, ((Boolean) v) ? 1 : 0);
                else if (v instanceof Long || v instanceof Double || v instanceof String) st.setObject(i + 1, v);
                else st.setString(i + 1, Json.write(v));
            }
            StringBuilder sb = new StringBuilder("[");
            if (st.execute()) {
                try (ResultSet rs = st.getResultSet()) {
                    ResultSetMetaData md = rs.getMetaData();
                    int n = md.getColumnCount();
                    boolean first = true;
                    while (rs.next()) {
                        if (!first) sb.append(',');
                        first = false;
                        sb.append('{');
                        for (int c = 1; c <= n; c++) {
                            if (c > 1) sb.append(',');
                            Json.string(sb, md.getColumnLabel(c));
                            sb.append(':');
                            cell(sb, rs, c, md.getColumnType(c));
                        }
                        sb.append('}');
                    }
                }
            }
            return sb.append(']').toString();
        }
    }

    private static void cell(StringBuilder sb, ResultSet rs, int c, int type) throws SQLException {
        Object v;
        switch (type) {
            case Types.BIT: case Types.BOOLEAN: v = rs.getObject(c); if (v instanceof Boolean) v = ((Boolean) v) ? Boolean.TRUE : Boolean.FALSE; break;
            case Types.BINARY: case Types.VARBINARY: case Types.LONGVARBINARY: case Types.BLOB:
                byte[] b = rs.getBytes(c); v = b == null ? null : Base64.getEncoder().encodeToString(b); break;
            case Types.DATE: case Types.TIME: case Types.TIMESTAMP: case Types.TIMESTAMP_WITH_TIMEZONE: case Types.TIME_WITH_TIMEZONE:
                v = rs.getString(c); break;
            default: v = rs.getObject(c);
        }
        if (rs.wasNull() || v == null) { sb.append("null"); return; }
        if (v instanceof Boolean) sb.append(v.toString());
        else if (v instanceof Number) {
            if (v instanceof BigDecimal) sb.append(((BigDecimal) v).toPlainString());
            else if (v instanceof Double && (((Double) v).isNaN() || ((Double) v).isInfinite())) sb.append("null");
            else if (v instanceof Float && (((Float) v).isNaN() || ((Float) v).isInfinite())) sb.append("null");
            else sb.append(v.toString());
        } else if (v instanceof java.sql.Clob) { java.sql.Clob cl = (java.sql.Clob) v; Json.string(sb, cl.getSubString(1, (int) cl.length())); }
        else Json.string(sb, v.toString());
    }

    /** Rewrites {@code @Name} outside quotes/comments to {@code ?}; the names are appended to {@code names} in order. */
    public static String bindNamed(String t, List<String> names) {
        StringBuilder out = new StringBuilder();
        int i = 0, n = t.length();
        while (i < n) {
            char c = t.charAt(i);
            if (c == '\'' || c == '"' || c == '`') {
                int j = i + 1;
                while (j < n) {
                    if (t.charAt(j) == c) { if (j + 1 < n && t.charAt(j + 1) == c) { j += 2; continue; } break; }
                    j++;
                }
                int e = Math.min(j + 1, n);
                out.append(t, i, e); i = e;
            } else if (c == '[') {
                int j = t.indexOf(']', i);
                int e = j < 0 ? n : j + 1;
                out.append(t, i, e); i = e;
            } else if (c == '-' && i + 1 < n && t.charAt(i + 1) == '-') {
                int j = t.indexOf('\n', i);
                if (j < 0) j = n;
                out.append(t, i, j); i = j;
            } else if (c == '/' && i + 1 < n && t.charAt(i + 1) == '*') {
                int j = t.indexOf("*/", i + 2);
                int e = j < 0 ? n : j + 2;
                out.append(t, i, e); i = e;
            } else if (c == '@' && i + 1 < n && isStart(t.charAt(i + 1)) && !(i > 0 && (t.charAt(i - 1) == '@' || isWord(t.charAt(i - 1))))) {
                int j = i + 1;
                while (j < n && isWord(t.charAt(j))) j++;
                names.add(t.substring(i + 1, j));
                out.append('?'); i = j;
            } else { out.append(c); i++; }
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

    /** Minimal JSON reader/writer (objects, arrays, strings, numbers, booleans, null). */
    static final class Json {
        private final String s;
        private int p;
        private Json(String s) { this.s = s; }

        static Object parse(String text) {
            Json j = new Json(text);
            j.ws();
            Object v = j.value();
            j.ws();
            if (j.p != text.length()) throw new IllegalArgumentException("trailing JSON content");
            return v;
        }

        private void ws() { while (p < s.length() && Character.isWhitespace(s.charAt(p))) p++; }

        private Object value() {
            if (p >= s.length()) throw new IllegalArgumentException("unexpected end of JSON");
            char c = s.charAt(p);
            if (c == '{') {
                p++; Map<String, Object> m = new LinkedHashMap<String, Object>();
                ws();
                if (s.charAt(p) == '}') { p++; return m; }
                for (;;) {
                    ws(); String k = string(); ws(); expect(':'); ws();
                    m.put(k, value()); ws();
                    if (s.charAt(p) == ',') { p++; continue; }
                    expect('}'); return m;
                }
            }
            if (c == '[') {
                p++; List<Object> l = new ArrayList<Object>();
                ws();
                if (s.charAt(p) == ']') { p++; return l; }
                for (;;) {
                    ws(); l.add(value()); ws();
                    if (s.charAt(p) == ',') { p++; continue; }
                    expect(']'); return l;
                }
            }
            if (c == '"') return string();
            if (s.startsWith("true", p)) { p += 4; return Boolean.TRUE; }
            if (s.startsWith("false", p)) { p += 5; return Boolean.FALSE; }
            if (s.startsWith("null", p)) { p += 4; return null; }
            int st = p;
            while (p < s.length() && "+-0123456789.eE".indexOf(s.charAt(p)) >= 0) p++;
            String num = s.substring(st, p);
            if (num.isEmpty()) throw new IllegalArgumentException("bad JSON at " + st);
            if (num.indexOf('.') < 0 && num.indexOf('e') < 0 && num.indexOf('E') < 0) {
                try { return Long.valueOf(num); } catch (NumberFormatException ex) { /* fall through to double */ }
            }
            return Double.valueOf(num);
        }

        private void expect(char c) {
            if (p >= s.length() || s.charAt(p) != c) throw new IllegalArgumentException("expected '" + c + "' at " + p);
            p++;
        }

        private String string() {
            expect('"');
            StringBuilder b = new StringBuilder();
            while (p < s.length()) {
                char c = s.charAt(p++);
                if (c == '"') return b.toString();
                if (c != '\\') { b.append(c); continue; }
                char e = s.charAt(p++);
                switch (e) {
                    case 'n': b.append('\n'); break;
                    case 't': b.append('\t'); break;
                    case 'r': b.append('\r'); break;
                    case 'b': b.append('\b'); break;
                    case 'f': b.append('\f'); break;
                    case 'u': b.append((char) Integer.parseInt(s.substring(p, p + 4), 16)); p += 4; break;
                    default: b.append(e);
                }
            }
            throw new IllegalArgumentException("unterminated JSON string");
        }

        static void string(StringBuilder b, String v) {
            b.append('"');
            for (int i = 0; i < v.length(); i++) {
                char c = v.charAt(i);
                switch (c) {
                    case '"': b.append("\\\""); break;
                    case '\\': b.append("\\\\"); break;
                    case '\n': b.append("\\n"); break;
                    case '\r': b.append("\\r"); break;
                    case '\t': b.append("\\t"); break;
                    default:
                        if (c < 0x20) b.append(String.format("\\u%04x", (int) c)); else b.append(c);
                }
            }
            b.append('"');
        }

        @SuppressWarnings("unchecked")
        static String write(Object v) {
            StringBuilder b = new StringBuilder();
            w(b, v);
            return b.toString();
        }

        @SuppressWarnings("unchecked")
        private static void w(StringBuilder b, Object v) {
            if (v == null) b.append("null");
            else if (v instanceof String) string(b, (String) v);
            else if (v instanceof Map) {
                b.append('{'); boolean f = true;
                for (Map.Entry<String, Object> e : ((Map<String, Object>) v).entrySet()) { if (!f) b.append(','); f = false; string(b, e.getKey()); b.append(':'); w(b, e.getValue()); }
                b.append('}');
            } else if (v instanceof List) {
                b.append('['); boolean f = true;
                for (Object o : (List<Object>) v) { if (!f) b.append(','); f = false; w(b, o); }
                b.append(']');
            } else b.append(v.toString());
        }
    }
}
