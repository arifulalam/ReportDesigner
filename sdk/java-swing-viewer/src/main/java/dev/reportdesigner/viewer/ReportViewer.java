package dev.reportdesigner.viewer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.reportdesigner.ReportEngine;
import javafx.application.Platform;
import javafx.concurrent.Worker;
import javafx.embed.swing.JFXPanel;
import javafx.scene.Scene;
import javafx.scene.web.WebEngine;
import javafx.scene.web.WebView;

import javax.swing.*;
import javax.swing.filechooser.FileNameExtensionFilter;
import java.awt.*;
import java.awt.print.PrinterJob;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A drop-in report viewer: toolbar (parameters, refresh, page navigation, zoom, print, export) over a
 * JavaFX {@link WebView} (hosted in a {@link JFXPanel}) that renders the same HTML every other host renders —
 * so a report looks identical here, in a browser, or in an exported PDF.
 *
 * <p>Needs the {@code javafx-controls}/{@code javafx-web}/{@code javafx-swing} modules on the classpath, with
 * the classifier matching your target OS (this module only declares them as {@code provided}; see the module's
 * README). Targets Java 11+.
 *
 * <p>All public methods are meant to be called from the Swing event dispatch thread (EDT), same as any other
 * Swing component; internally, anything that touches the {@link WebView} hops to the JavaFX Application
 * Thread via {@link Platform#runLater}, and results hop back via {@link SwingUtilities#invokeLater}.
 */
public final class ReportViewer extends JPanel {

    /** Raised instead of throwing out of a UI callback when a render, print or export call fails. */
    @FunctionalInterface
    public interface RenderErrorListener {
        void onRenderError(Throwable error);
    }

    // shared, daemon-threaded: never blocks JVM shutdown, and rendering can be CPU/IO work best kept off the EDT
    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "reportdesigner-viewer");
        t.setDaemon(true);
        return t;
    });

    private static final int[] ZOOM_PRESETS = { 50, 75, 100, 125, 150, 200 };
    // NavigateToString-style size limit doesn't apply here: WebEngine.loadContent takes an arbitrary String.

    private final ObjectMapper mapper = new ObjectMapper();
    private final List<RenderErrorListener> errorListeners = new ArrayList<>();

    private final JButton paramsButton = new JButton("Parameters…");
    private final JButton refreshButton = new JButton("Refresh");
    private final JButton firstPageButton = new JButton("⏮");
    private final JButton prevPageButton = new JButton("◀");
    private final JTextField pageField = new JTextField("1", 3);
    private final JLabel pageOfLabel = new JLabel("of 1");
    private final JButton nextPageButton = new JButton("▶");
    private final JButton lastPageButton = new JButton("⏭");
    private final JComboBox<String> zoomBox = new JComboBox<>();
    private final JButton printButton = new JButton("Print");
    private final JButton exportButton = new JButton("Export ▾");
    private final JPopupMenu exportMenu = new JPopupMenu();
    private final JLabel statusLabel = new JLabel("");

    private final JFXPanel fxPanel = new JFXPanel();
    private WebView webView;
    private WebEngine webEngine;
    private volatile double zoom = 1.0;

    private ReportEngine engine;
    private ObjectNode currentRequest;
    private volatile CompletableFuture<Void> pendingNav;
    private int pageCount = 1;
    private int currentPage = 1;

    public ReportViewer() {
        super(new BorderLayout());
        statusLabel.setForeground(new Color(0xB2, 0x22, 0x22)); // firebrick
        buildToolbar();
        add(buildToolbarBar(), BorderLayout.NORTH);
        add(fxPanel, BorderLayout.CENTER);
        Platform.runLater(this::initFx);
    }

    /** The engine used to render, print-preview and export. Must be set before {@link #load}. */
    public void setEngine(ReportEngine engine) { this.engine = engine; }
    public ReportEngine getEngine() { return engine; }

    public void addRenderErrorListener(RenderErrorListener l) { errorListeners.add(l); }
    public void removeRenderErrorListener(RenderErrorListener l) { errorListeners.remove(l); }

    /** Total pages in the report currently shown (1 while nothing has been rendered yet). */
    public int getPageCount() { return pageCount; }

    /** The page currently scrolled to (1-based). */
    public int getCurrentPage() { return currentPage; }

    /**
     * Renders {@code request} (the one-document request Jackson tree: {@code {"report":{...},"parameters":{...},
     * "data":{...},...}}, exactly what {@link ReportEngine#renderHtml} takes, parsed into a tree). When the report
     * declares {@code parameters} and {@code promptForParameters} is true (the default), a dialog built from
     * those parameter definitions is shown first; values already in {@code request}'s {@code parameters} object
     * are used as the dialog's starting values. The returned future completes with {@code false} if the user
     * cancelled the dialog (nothing is rendered in that case).
     */
    public CompletableFuture<Boolean> load(ObjectNode request) { return load(request, true); }

    public CompletableFuture<Boolean> load(ObjectNode request, boolean promptForParameters) {
        if (request == null) throw new IllegalArgumentException("request is null");
        if (engine == null) throw new IllegalStateException("Call setEngine(...) before load(...).");
        List<ParameterInfo> parameters = ParameterSchema.parse(request.get("report"));
        if (promptForParameters && !parameters.isEmpty()) {
            ParameterPromptDialog dialog = new ParameterPromptDialog(
                    SwingUtilities.getWindowAncestor(this), engine, request, parameters);
            dialog.setVisible(true); // modal: blocks the EDT until closed, same as WinForms/WPF's ShowDialog
            if (!dialog.isAccepted()) return CompletableFuture.completedFuture(false);
            ObjectNode params = request.has("parameters") && request.get("parameters").isObject()
                    ? (ObjectNode) request.get("parameters") : request.putObject("parameters");
            dialog.getResult().forEach(params::set);
        }
        this.currentRequest = request;
        return renderAsync().thenApply(v -> true);
    }

    /** Re-renders the request last given to {@link #load}, e.g. after changing parameters programmatically. */
    public CompletableFuture<Void> refresh() { return renderAsync(); }

    /** Reopens the parameter dialog (only meaningful after {@link #load}), then re-renders on OK. */
    public CompletableFuture<Void> editParameters() {
        if (currentRequest == null || engine == null) return CompletableFuture.completedFuture(null);
        List<ParameterInfo> parameters = ParameterSchema.parse(currentRequest.get("report"));
        if (parameters.isEmpty()) return CompletableFuture.completedFuture(null);
        ParameterPromptDialog dialog = new ParameterPromptDialog(
                SwingUtilities.getWindowAncestor(this), engine, currentRequest, parameters);
        dialog.setVisible(true);
        if (!dialog.isAccepted()) return CompletableFuture.completedFuture(null);
        ObjectNode params = currentRequest.has("parameters") && currentRequest.get("parameters").isObject()
                ? (ObjectNode) currentRequest.get("parameters") : currentRequest.putObject("parameters");
        dialog.getResult().forEach(params::set);
        return renderAsync();
    }

    /** Scrolls to the given 1-based page, clamped to {@code 1..getPageCount()}. */
    public CompletableFuture<Void> goToPage(int page) {
        CompletableFuture<Void> cf = new CompletableFuture<>();
        int target = Math.max(1, Math.min(pageCount, page));
        Platform.runLater(() -> {
            try {
                webEngine.executeScript("(function(){var p=document.querySelector('.rdn-page[data-page=\"" + target + "\"]');"
                        + "if(p)p.scrollIntoView({block:'start'});})();");
                SwingUtilities.invokeLater(() -> { currentPage = target; updatePageControls(); cf.complete(null); });
            } catch (Exception ex) {
                SwingUtilities.invokeLater(() -> { onError(ex); cf.completeExceptionally(ex); });
            }
        });
        return cf;
    }

    /** Zoom level, 1.0 = 100%. Setting it updates the toolbar's zoom picker too. */
    public double getZoom() { return zoom; }

    public void setZoom(double value) {
        zoom = value;
        Platform.runLater(() -> webView.setZoom(value));
        selectZoomPreset(value);
    }

    /** Opens the print dialog, then prints the currently rendered report through it. */
    public CompletableFuture<Void> print() {
        CompletableFuture<Void> cf = new CompletableFuture<>();
        PrinterJob job = PrinterJob.getPrinterJob();
        if (job == null || !job.printDialog()) { // java.awt.print.PrinterJob has no owner-window overload
            cf.complete(null);
            return cf;
        }
        Platform.runLater(() -> {
            try {
                webEngine.print(job);
                job.endJob();
                cf.complete(null);
            } catch (Exception ex) {
                SwingUtilities.invokeLater(() -> onError(ex));
                cf.completeExceptionally(ex);
            }
        });
        return cf;
    }

    /**
     * Renders the current request to {@code format} ("pdf", "xlsx", "docx" or "csv") and writes it to
     * {@code path}, or — when {@code path} is null — prompts with a save dialog. Completes with the path
     * written to, or null if there is nothing to export or the user cancelled the dialog.
     */
    public CompletableFuture<File> export(String format) { return export(format, null); }

    public CompletableFuture<File> export(String format, File path) {
        if (currentRequest == null || engine == null) return CompletableFuture.completedFuture(null);
        if (path == null) {
            JFileChooser chooser = new JFileChooser();
            chooser.setSelectedFile(new File(suggestedFileName(format)));
            chooser.setFileFilter(new FileNameExtensionFilter(exportFilterLabel(format), format));
            if (chooser.showSaveDialog(this) != JFileChooser.APPROVE_OPTION) return CompletableFuture.completedFuture(null);
            path = chooser.getSelectedFile();
        }
        File finalPath = path;
        ObjectNode request = currentRequest;
        return CompletableFuture.supplyAsync(() -> {
            try {
                byte[] bytes;
                switch (format) {
                    case "pdf": bytes = engine.renderPdf(request.toString()); break;
                    case "xlsx": bytes = engine.renderXlsx(request.toString()); break;
                    case "docx": bytes = engine.renderDocx(request.toString()); break;
                    // renderCsv's string already starts with a U+FEFF byte-order-mark character, which
                    // String.getBytes(UTF_8) encodes as-is (it never adds its own preamble) — matches the
                    // convention used by ReportDesigner.WinForms/.Wpf and examples/dotnet/Program.cs.
                    case "csv": bytes = engine.renderCsv(request.toString()).getBytes(StandardCharsets.UTF_8); break;
                    default: throw new IllegalArgumentException("Unknown export format '" + format + "'.");
                }
                Files.write(finalPath.toPath(), bytes);
                return finalPath;
            } catch (IOException | RuntimeException ex) { // ReportException extends RuntimeException
                SwingUtilities.invokeLater(() -> onError(ex));
                return null;
            }
        }, EXECUTOR);
    }

    private static String exportFilterLabel(String format) {
        switch (format) {
            case "pdf": return "PDF files";
            case "xlsx": return "Excel workbook";
            case "docx": return "Word document";
            case "csv": return "CSV files";
            default: return "All files";
        }
    }

    private String suggestedFileName(String format) {
        String name = "report";
        try {
            JsonNode report = currentRequest.get("report");
            if (report != null && report.has("name") && report.get("name").isTextual()) {
                name = report.get("name").asText().replaceAll("[^A-Za-z0-9_-]", "-");
            }
        } catch (RuntimeException ignored) { /* keep default name */ }
        return name + "." + format;
    }

    private CompletableFuture<Void> renderAsync() {
        statusLabel.setText("");
        CompletableFuture<Void> result = new CompletableFuture<>();
        pendingNav = result;
        ObjectNode request = currentRequest;
        EXECUTOR.execute(() -> {
            try {
                String html = engine.renderHtml(request.toString());
                Platform.runLater(() -> webEngine.loadContent(html));
            } catch (Exception ex) {
                SwingUtilities.invokeLater(() -> { onError(ex); result.completeExceptionally(ex); });
            }
        });
        return result;
    }

    private void initFx() {
        webView = new WebView();
        webEngine = webView.getEngine();
        webView.setZoom(zoom);
        webEngine.getLoadWorker().stateProperty().addListener((obs, oldState, state) -> {
            if (state == Worker.State.SUCCEEDED) {
                int count;
                try {
                    Object n = webEngine.executeScript("document.querySelectorAll('.rdn-page').length");
                    count = (n instanceof Number) ? Math.max(1, ((Number) n).intValue()) : 1;
                } catch (Exception ex) { count = 1; } // never let a transient script failure escape this listener
                int finalCount = count;
                SwingUtilities.invokeLater(() -> {
                    pageCount = finalCount;
                    currentPage = 1;
                    updatePageControls();
                    CompletableFuture<Void> p = pendingNav;
                    if (p != null) p.complete(null);
                });
            } else if (state == Worker.State.FAILED) {
                Throwable ex = webEngine.getLoadWorker().getException();
                Throwable reported = ex != null ? ex : new RuntimeException("The report page failed to load.");
                SwingUtilities.invokeLater(() -> {
                    onError(reported);
                    CompletableFuture<Void> p = pendingNav;
                    if (p != null) p.completeExceptionally(reported);
                });
            }
        });
        fxPanel.setScene(new Scene(webView));
    }

    private void onError(Throwable ex) {
        statusLabel.setText(ex.getMessage());
        for (RenderErrorListener l : new ArrayList<>(errorListeners)) l.onRenderError(ex);
    }

    private void buildToolbar() {
        paramsButton.addActionListener(e -> fire(this::editParameters));
        refreshButton.addActionListener(e -> fire(this::refresh));
        firstPageButton.addActionListener(e -> fire(() -> goToPage(1)));
        prevPageButton.addActionListener(e -> fire(() -> goToPage(currentPage - 1)));
        nextPageButton.addActionListener(e -> fire(() -> goToPage(currentPage + 1)));
        lastPageButton.addActionListener(e -> fire(() -> goToPage(pageCount)));
        pageField.addActionListener(e -> {
            try { fire(() -> goToPage(Integer.parseInt(pageField.getText().trim()))); }
            catch (NumberFormatException ex) { pageField.setText(String.valueOf(currentPage)); }
        });
        for (int z : ZOOM_PRESETS) zoomBox.addItem(z + "%");
        zoomBox.setSelectedItem("100%");
        zoomBox.addActionListener(e -> {
            String text = (String) zoomBox.getSelectedItem();
            if (text != null) {
                try { setZoom(Integer.parseInt(text.substring(0, text.length() - 1)) / 100.0); }
                catch (NumberFormatException ignored) { /* keep current zoom */ }
            }
        });
        printButton.addActionListener(e -> fire(this::print));
        for (String[] entry : new String[][] { { "PDF…", "pdf" }, { "Excel (.xlsx)…", "xlsx" }, { "Word (.docx)…", "docx" }, { "CSV…", "csv" } }) {
            JMenuItem item = new JMenuItem(entry[0]);
            String format = entry[1];
            item.addActionListener(e -> fire(() -> export(format)));
            exportMenu.add(item);
        }
        exportButton.addActionListener(e -> exportMenu.show(exportButton, 0, exportButton.getHeight()));
        updatePageControls();
    }

    // every toolbar handler is void (Swing ActionListener's contract), so if its underlying CompletableFuture
    // completes exceptionally there is no caller left to catch it; this routes that failure through onError
    // instead of letting it surface only as a buried, unobserved-exception log entry.
    private void fire(java.util.function.Supplier<CompletableFuture<?>> action) {
        action.get().exceptionally(ex -> { SwingUtilities.invokeLater(() -> onError(unwrap(ex))); return null; });
    }

    private static Throwable unwrap(Throwable ex) {
        return (ex instanceof java.util.concurrent.CompletionException && ex.getCause() != null) ? ex.getCause() : ex;
    }

    private JToolBar buildToolbarBar() {
        JToolBar bar = new JToolBar();
        bar.setFloatable(false);
        bar.add(paramsButton);
        bar.add(refreshButton);
        bar.addSeparator();
        bar.add(firstPageButton);
        bar.add(prevPageButton);
        bar.add(pageField);
        bar.add(pageOfLabel);
        bar.add(nextPageButton);
        bar.add(lastPageButton);
        bar.addSeparator();
        bar.add(new JLabel("Zoom "));
        bar.add(zoomBox);
        bar.addSeparator();
        bar.add(printButton);
        bar.add(exportButton);
        bar.add(Box.createHorizontalStrut(10));
        bar.add(statusLabel);
        return bar;
    }

    private void selectZoomPreset(double value) {
        int pct = (int) Math.round(value * 100);
        for (int z : ZOOM_PRESETS) {
            if (z == pct) { zoomBox.setSelectedItem(z + "%"); return; }
        }
    }

    private void updatePageControls() {
        pageField.setText(String.valueOf(currentPage));
        pageOfLabel.setText("of " + pageCount);
        firstPageButton.setEnabled(currentPage > 1);
        prevPageButton.setEnabled(currentPage > 1);
        nextPageButton.setEnabled(currentPage < pageCount);
        lastPageButton.setEnabled(currentPage < pageCount);
    }

    /** Builds a request tree from a report JSON string and a rows map, the shape {@link #load} expects. */
    public ObjectNode newRequest(String reportJson) {
        try {
            ObjectNode request = mapper.createObjectNode();
            request.set("report", mapper.readTree(reportJson));
            return request;
        } catch (IOException ex) {
            throw new IllegalArgumentException("Invalid report JSON: " + ex.getMessage(), ex);
        }
    }

    static ObjectNode cloneWithoutParameters(ObjectMapper mapper, ObjectNode source) {
        ObjectNode copy = mapper.createObjectNode();
        Iterator<Map.Entry<String, JsonNode>> fields = source.fields();
        while (fields.hasNext()) {
            Map.Entry<String, JsonNode> f = fields.next();
            if (!"parameters".equals(f.getKey())) copy.set(f.getKey(), f.getValue());
        }
        return copy;
    }
}

/** Parses a report's {@code parameters} array for the prompt dialog, and converts values between JSON and Java types. */
final class ParameterSchema {
    private ParameterSchema() { }

    static List<ParameterInfo> parse(JsonNode report) {
        List<ParameterInfo> result = new ArrayList<>();
        if (report == null) return result;
        JsonNode arr = report.get("parameters");
        if (arr == null || !arr.isArray()) return result;
        for (JsonNode el : arr) {
            ParameterInfo info = new ParameterInfo();
            info.name = el.path("name").asText("");
            info.type = el.path("type").asText("string");
            info.prompt = (el.hasNonNull("prompt")) ? el.get("prompt").asText() : null;
            info.required = el.path("required").asBoolean(false);
            info.multiValue = el.path("multiValue").asBoolean(false);
            info.allowRange = el.path("allowRange").asBoolean(false);
            info.defaultValue = el.has("defaultValue") ? toJava(el.get("defaultValue")) : null;
            JsonNode values = el.get("values");
            if (values != null && values.isArray()) {
                List<Option> list = new ArrayList<>();
                for (JsonNode v : values) list.add(new Option(v.path("label").asText(""), toJava(v.get("value"))));
                info.values = list;
            }
            JsonNode dyn = el.get("dynamicValues");
            if (dyn != null && dyn.isObject()) {
                DynamicValuesInfo d = new DynamicValuesInfo();
                d.source = dyn.path("source").asText("");
                d.labelField = dyn.path("labelField").asText("");
                d.valueField = dyn.path("valueField").asText("");
                JsonNode dep = dyn.get("dependsOn");
                if (dep != null && dep.isArray()) for (JsonNode x : dep) d.dependsOn.add(x.asText());
                info.dynamicValues = d;
            }
            result.add(info);
        }
        return result;
    }

    static Object toJava(JsonNode n) {
        if (n == null || n.isNull() || n.isMissingNode()) return null;
        if (n.isTextual()) return n.asText();
        if (n.isBoolean()) return n.asBoolean();
        if (n.isIntegralNumber()) return n.asLong();
        if (n.isNumber()) return n.asDouble();
        if (n.isArray()) {
            List<Object> list = new ArrayList<>();
            for (JsonNode c : n) list.add(toJava(c));
            return list;
        }
        if (n.isObject()) {
            Map<String, Object> map = new java.util.LinkedHashMap<>();
            n.fields().forEachRemaining(e -> map.put(e.getKey(), toJava(e.getValue())));
            return map;
        }
        return null;
    }
}

/** One {@code report.parameters[]} entry, parsed for the prompt dialog. */
final class ParameterInfo {
    String name = "";
    String type = "string";
    String prompt;
    boolean required;
    boolean multiValue;
    boolean allowRange;
    Object defaultValue;
    List<Option> values;
    DynamicValuesInfo dynamicValues;
}

/** One entry of a parameter's static {@code values} list, or one returned by {@code parameterOptions}. */
final class Option {
    final String label;
    final Object value;
    Option(String label, Object value) { this.label = label; this.value = value; }
    @Override public String toString() { return label; }
}

final class DynamicValuesInfo {
    String source = "";
    String labelField = "";
    String valueField = "";
    List<String> dependsOn = new ArrayList<>();
    List<String> parentNames() {
        List<String> names = new ArrayList<>();
        for (String d : dependsOn) names.add(d.split("=")[0]);
        return names;
    }
}
