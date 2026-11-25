package dev.reportdesigner;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;

class JdbcDataSourceProviderTest {
    private static void eq(Object got, Object want, String m) { assertEquals(want, got, m); }

    static List<Object> bound = new ArrayList<Object>();
    static String lastSql; static boolean closed;

    static Connection fakeConn() {
        final Object[][] rows = { { "Ada", 1L, new java.math.BigDecimal("1.50"), null, "a\"b\n" }, { "Linus", 2L, new java.math.BigDecimal("2"), Boolean.TRUE, "x" } };
        final String[] cols = { "Name", "N", "Amt", "Flag", "Txt" };
        final int[] types = { Types.VARCHAR, Types.BIGINT, Types.DECIMAL, Types.BIT, Types.VARCHAR };
        final int[] pos = { -1 };
        final boolean[] wasNull = { false };
        final ResultSetMetaData md = (ResultSetMetaData) Proxy.newProxyInstance(JdbcDataSourceProviderTest.class.getClassLoader(), new Class<?>[] { ResultSetMetaData.class }, (p, m, a) -> {
            if (m.getName().equals("getColumnCount")) return cols.length;
            if (m.getName().equals("getColumnLabel")) return cols[(Integer) a[0] - 1];
            if (m.getName().equals("getColumnType")) return types[(Integer) a[0] - 1];
            return null; });
        final ResultSet rs = (ResultSet) Proxy.newProxyInstance(JdbcDataSourceProviderTest.class.getClassLoader(), new Class<?>[] { ResultSet.class }, (p, m, a) -> {
            switch (m.getName()) {
                case "next": return ++pos[0] < rows.length;
                case "getMetaData": return md;
                case "getObject": { Object v = rows[pos[0]][(Integer) a[0] - 1]; wasNull[0] = v == null; return v; }
                case "wasNull": return wasNull[0];
                case "close": return null;
            }
            throw new UnsupportedOperationException(m.getName()); });
        final PreparedStatement st = (PreparedStatement) Proxy.newProxyInstance(JdbcDataSourceProviderTest.class.getClassLoader(), new Class<?>[] { PreparedStatement.class }, (p, m, a) -> {
            switch (m.getName()) {
                case "setQueryTimeout": return null;
                case "setObject": while (bound.size() < (Integer) a[0]) bound.add(null); bound.set((Integer) a[0] - 1, a[1]); return null;
                case "setInt": while (bound.size() < (Integer) a[0]) bound.add(null); bound.set((Integer) a[0] - 1, a[1]); return null;
                case "setString": while (bound.size() < (Integer) a[0]) bound.add(null); bound.set((Integer) a[0] - 1, a[1]); return null;
                case "execute": return true;
                case "getResultSet": return rs;
                case "close": return null;
            }
            throw new UnsupportedOperationException(m.getName()); });
        return (Connection) Proxy.newProxyInstance(JdbcDataSourceProviderTest.class.getClassLoader(), new Class<?>[] { Connection.class }, (p, m, a) -> {
            if (m.getName().equals("prepareStatement")) { lastSql = (String) a[0]; return st; }
            if (m.getName().equals("close")) { closed = true; return null; }
            throw new UnsupportedOperationException(m.getName()); });
    }

    @Test
    void bindsParametersAndReturnsRows() throws Exception {
        List<String> names = new ArrayList<String>();
        String t = JdbcDataSourceProvider.bindNamed("select '@no', \"@no\", [@no], @@ROWCOUNT, @A, @b_2 -- @c\n from t /* @d */ where x=@A", names);
        eq(names, Arrays.asList("A", "b_2", "A"), "bindNamed names");
        eq(t, "select '@no', \"@no\", [@no], @@ROWCOUNT, ?, ? -- @c\n from t /* @d */ where x=?", "bindNamed text");

        JdbcDataSourceProvider p = new JdbcDataSourceProvider().register("main", () -> fakeConn());
        String json = p.loadRowsJson("{\"name\":\"q\",\"type\":\"sql\",\"query\":\"select * from t where r=@Region and b=@On and z=@Zip\"}",
            "{\"Region\":\"EU\",\"On\":true,\"Other\":1}");
        eq(json, "[{\"Name\":\"Ada\",\"N\":1,\"Amt\":1.50,\"Flag\":null,\"Txt\":\"a\\\"b\\n\"},{\"Name\":\"Linus\",\"N\":2,\"Amt\":2,\"Flag\":true,\"Txt\":\"x\"}]", "rows json");
        eq(lastSql, "select * from t where r=? and b=? and z=?", "sql rewritten");
        eq(bound, Arrays.asList("EU", 1, null), "params bound (true -> 1, missing -> null)");
        eq(closed, true, "connection closed");

        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"sql\",\"connection\":\"zzz\",\"query\":\"select 1\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("\"zzz\" is not registered") && e.getMessage().contains("main"), true, "unknown connection"); }
        try { p.loadRowsJson("{\"name\":\"q\",\"type\":\"rest\"}", "{}"); fail("no exception"); }
        catch (IllegalArgumentException e) { eq(e.getMessage().contains("only \"sql\""), true, "non-sql source"); }
    }
}
