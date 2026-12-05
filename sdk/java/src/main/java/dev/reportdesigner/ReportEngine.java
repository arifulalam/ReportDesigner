package dev.reportdesigner;

import com.sun.jna.Pointer;
import java.nio.charset.StandardCharsets;

/**
 * The report engine. Create one per application, reuse it, close it at shutdown. Rendering is thread-safe;
 * call {@link #addFont} before rendering starts.
 *
 * <pre>{@code
 * try (ReportEngine engine = new ReportEngine(new MyJdbcProvider())) {
 *     byte[] pdf = engine.renderPdf(requestJson);
 * }
 * }</pre>
 *
 * The request is one JSON document: {@code {"report": {...}, "parameters": {...}, "data": {...}, "subreports": {...},
 * "now": "2026-11-22T09:00:00Z", "tier": "community"}} (build it with Jackson/Gson/org.json, whatever you already use).
 */
public final class ReportEngine implements AutoCloseable {

    /** Supplies rows for sql/rest data sources (e.g. via JDBC). */
    public interface DataSourceProvider {
        /**
         * @param dataSourceJson the source definition: {"name","type","connection","query",...}
         * @param paramsJson report parameters in effect for this (sub)report, as a JSON object (dates as ISO-8601 strings)
         * @return a JSON array of row objects; throw to fail the render with your message
         */
        String loadRowsJson(String dataSourceJson, String paramsJson) throws Exception;
    }

    public static final int FORMAT_HTML = 0;
    public static final int FORMAT_PDF = 1;
    public static final int FORMAT_XLSX = 2;
    public static final int FORMAT_DOCX = 3;
    public static final int FORMAT_CSV = 4;
    public static final int FORMAT_ESCPOS = 5;
    public static final int FORMAT_OPTIONS = 6;
    public static final int FORMAT_ZPL = 7;
    public static final int FORMAT_EPL = 8;

    // held in a field for the engine's whole life: JNA callbacks must not be garbage collected while native code may call them
    private final Rd.DataCallback callback;
    private volatile Pointer handle;

    public ReportEngine() { this(null); }

    public ReportEngine(DataSourceProvider provider) {
        this.callback = provider == null ? null : new Rd.DataCallback() {
            @Override public int invoke(Pointer user, String ds, String params, Pointer sink) {
                try {
                    byte[] rows = provider.loadRowsJson(ds, params).getBytes(StandardCharsets.UTF_8);
                    Rd.LIB.rd_sink_write(sink, rows, new Rd.SizeT(rows.length));
                    return 0;
                } catch (Throwable t) { // never throw into native code
                    byte[] m = String.valueOf(t.getMessage() != null ? t.getMessage() : t).getBytes(StandardCharsets.UTF_8);
                    Rd.LIB.rd_sink_write(sink, m, new Rd.SizeT(m.length));
                    return 1;
                }
            }
        };
        this.handle = Rd.LIB.rd_engine_new();
    }

    public static String nativeVersion() { return Rd.LIB.rd_version(); }

    /** Register a TrueType/OpenType font for embedding (Bengali, Arabic, ...). {@code family} may be null. */
    public void addFont(byte[] fontBytes, String family) {
        Rd.Buf.ByReference out = new Rd.Buf.ByReference();
        int rc = Rd.LIB.rd_add_font(handle(), fontBytes, new Rd.SizeT(fontBytes.length), family, out);
        check(rc, out);
    }

    public String renderHtml(String requestJson) { return new String(render(requestJson, FORMAT_HTML), StandardCharsets.UTF_8); }

    public byte[] renderPdf(String requestJson) { return render(requestJson, FORMAT_PDF); }

    /** Excel workbook (.xlsx) bytes. */
    public byte[] renderXlsx(String requestJson) { return render(requestJson, FORMAT_XLSX); }

    /** Word document (.docx) bytes. */
    public byte[] renderDocx(String requestJson) { return render(requestJson, FORMAT_DOCX); }

    /** ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer unchanged). */
    public byte[] renderEscpos(String requestJson) { return render(requestJson, FORMAT_ESCPOS); }

    /** Zebra ZPL II bytes for a label printer (one ^XA...^XZ block per page). */
    public byte[] renderZpl(String requestJson) { return render(requestJson, FORMAT_ZPL); }

    /** Eltron/Zebra EPL2 bytes for a label printer (one N...P1 block per page). */
    public byte[] renderEpl(String requestJson) { return render(requestJson, FORMAT_EPL); }

    /** The value list of a query-backed or cascading parameter as JSON ({@code [{"label":..,"value":..}]}); the request names it in {@code "parameter"} and {@code "parameters"} holds the values chosen so far. */
    public String parameterOptions(String requestJson) { return new String(render(requestJson, FORMAT_OPTIONS), StandardCharsets.UTF_8); }

    /** CSV text (UTF-8, starts with a byte-order mark; numbers raw, dates ISO-8601). */
    public String renderCsv(String requestJson) { return new String(render(requestJson, FORMAT_CSV), java.nio.charset.StandardCharsets.UTF_8); }

    /** {"used":[...],"unlicensed":[{"feature","tier"}]} for a report definition; tier may be null (community). */
    public static String featuresUsed(String reportJson, String tier) {
        Rd.Buf.ByReference out = new Rd.Buf.ByReference();
        int rc = Rd.LIB.rd_features_used(reportJson, tier, out);
        return new String(check(rc, out), StandardCharsets.UTF_8);
    }

    private byte[] render(String requestJson, int format) {
        Rd.Buf.ByReference out = new Rd.Buf.ByReference();
        int rc = Rd.LIB.rd_render(handle(), requestJson, format, callback, null, out);
        return check(rc, out);
    }

    private static byte[] check(int rc, Rd.Buf.ByReference out) {
        out.read();
        long n = out.len.longValue();
        byte[] bytes = n == 0 ? new byte[0] : out.data.getByteArray(0, (int) n);
        Rd.LIB.rd_buffer_free(out);
        if (rc != 0) throw new ReportException(new String(bytes, StandardCharsets.UTF_8));
        return bytes;
    }

    private Pointer handle() {
        Pointer h = handle;
        if (h == null) throw new ReportException("engine is closed");
        return h;
    }

    @Override public synchronized void close() {
        Pointer h = handle;
        handle = null;
        if (h != null) Rd.LIB.rd_engine_free(h);
    }
}
