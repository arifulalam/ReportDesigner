package dev.reportdesigner;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class ReportEngineTest {
    private static final Path FX = Paths.get("..", "fixtures");

    private static String text(String f) throws Exception { return new String(Files.readAllBytes(FX.resolve(f)), StandardCharsets.UTF_8); }

    @Test void invoiceHtmlMatchesGolden() throws Exception {
        try (ReportEngine e = new ReportEngine()) {
            assertEquals(text("invoice.golden.html"), e.renderHtml(text("invoice-request.json")));
        }
    }

    @Test void invoicePdfMatchesGolden() throws Exception {
        try (ReportEngine e = new ReportEngine()) {
            assertArrayEquals(Files.readAllBytes(FX.resolve("invoice.golden.pdf")), e.renderPdf(text("invoice-request.json")));
            byte[] xlsx = e.renderXlsx(text("invoice-request.json")), docx = e.renderDocx(text("invoice-request.json"));
            assertEquals('P', (char) xlsx[0]); assertEquals('K', (char) xlsx[1]);
            assertEquals('P', (char) docx[0]); assertEquals('K', (char) docx[1]);
            assertTrue(new String(xlsx, StandardCharsets.ISO_8859_1).contains("xl/worksheets/sheet1.xml"));
            assertTrue(new String(docx, StandardCharsets.ISO_8859_1).contains("word/document.xml"));
        }
    }

    @Test void sqlCallbackGetsDefinitionAndDefaultedParameters() throws Exception {
        final List<String> seen = new ArrayList<String>();
        try (ReportEngine e = new ReportEngine((ds, params) -> {
            seen.add(ds); seen.add(params);
            return "[{\"Name\":\"Ada\"},{\"Name\":\"Grace\"}]";
        })) {
            String html = e.renderHtml(text("sql-request.json"));
            assertTrue(html.contains("Ada") && html.contains("Grace"));
        }
        assertEquals(2, seen.size());
        assertTrue(seen.get(0).contains("\"connection\":\"main\""));
        assertTrue(seen.get(1).contains("\"Region\":\"EU\""));
    }

    @Test void callbackErrorsKeepTheirMessage() throws Exception {
        try (ReportEngine e = new ReportEngine((ds, params) -> { throw new IllegalStateException("database offline"); })) {
            ReportException ex = assertThrows(ReportException.class, () -> e.renderHtml(text("sql-request.json")));
            assertTrue(ex.getMessage().contains("database offline"));
        }
    }

    @Test void clearErrors() throws Exception {
        ReportEngine e = new ReportEngine();
        assertTrue(assertThrows(ReportException.class, () -> e.renderHtml(text("sql-request.json"))).getMessage().contains("host provider"));
        assertThrows(ReportException.class, () -> e.renderHtml("{}"));
        e.close();
        assertTrue(assertThrows(ReportException.class, () -> e.renderHtml("{}")).getMessage().contains("closed"));
    }

    @Test void featuresAndVersion() throws Exception {
        JsonProbe.assertHasUsed(ReportEngine.featuresUsed(new String(Files.readAllBytes(Paths.get("..", "..", "packages", "sample", "invoice.report.json")), StandardCharsets.UTF_8), null));
        assertTrue(ReportEngine.nativeVersion().matches("\\d+\\.\\d+\\.\\d+.*"));
    }

    @Test void concurrentRenders() throws Exception {
        final String req = text("invoice-request.json");
        final String golden = text("invoice.golden.html");
        try (final ReportEngine e = new ReportEngine()) {
            List<Thread> ts = new ArrayList<Thread>();
            final List<Throwable> errs = java.util.Collections.synchronizedList(new ArrayList<Throwable>());
            for (int i = 0; i < 8; i++) {
                Thread t = new Thread(() -> { try { for (int k = 0; k < 10; k++) assertEquals(golden, e.renderHtml(req)); } catch (Throwable x) { errs.add(x); } });
                ts.add(t); t.start();
            }
            for (Thread t : ts) t.join();
            assertTrue(errs.isEmpty(), String.valueOf(errs));
        }
    }

    /** tiny helper so tests need no JSON library */
    static final class JsonProbe {
        static void assertHasUsed(String json) { assertTrue(json.startsWith("{\"used\":[\"") || json.contains("\"used\":["), json); }
    }
}
