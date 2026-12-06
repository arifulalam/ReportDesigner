package demo;

import dev.reportdesigner.ReportEngine;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** mvn compile exec:java            (optional: mvn compile exec:java -Dexec.args="South 1000") */
public class Render {
    public static void main(String[] args) throws Exception {
        Path shared = Path.of("..", "shared");
        String report = Files.readString(shared.resolve("sales.report.json"));
        String rows = Files.readString(shared.resolve("sales.data.json"));
        // a thermal/label printer has nothing to do with the sales register above; it's a second, self-contained report
        // (examples/shared/receipt.report.json, the same one templates/receipt.report.json ships as a starting point)
        String receiptReport = Files.readString(shared.resolve("receipt.report.json"));
        String receiptRequest = "{\"report\":" + receiptReport + ",\"now\":\"2026-11-30T09:00:00Z\"}";
        String region = args.length > 0 ? args[0] : "";                    // plain names only (no quotes), as this builds JSON by hand
        double min = args.length > 1 ? Double.parseDouble(args[1]) : 500;

        // the request is one JSON document; no JSON library needed when the pieces are already JSON
        String request = "{\"report\":" + report
            + ",\"parameters\":{\"Region\":\"" + region + "\",\"MinAmount\":" + min + "}"
            + ",\"data\":{\"sales\":" + rows + "}"
            + ",\"now\":\"2026-11-30T09:00:00Z\"}";

        Path out = Path.of("out");
        Files.createDirectories(out);
        try (ReportEngine engine = new ReportEngine()) {
            write(out.resolve("sales.pdf"), engine.renderPdf(request));
            write(out.resolve("sales.html"), engine.renderHtml(request).getBytes(StandardCharsets.UTF_8));
            write(out.resolve("sales.xlsx"), engine.renderXlsx(request));
            write(out.resolve("sales.docx"), engine.renderDocx(request));
            write(out.resolve("sales.csv"), engine.renderCsv(request).getBytes(StandardCharsets.UTF_8));

            // receipt printer formats: a thermal receipt (ESC/POS) and two label-printer dialects (Zebra ZPL, Eltron EPL)
            write(out.resolve("receipt.escpos"), engine.renderEscpos(receiptRequest));
            write(out.resolve("receipt.zpl"), engine.renderZpl(receiptRequest));
            write(out.resolve("receipt.epl"), engine.renderEpl(receiptRequest));
        }
    }

    static void write(Path path, byte[] bytes) throws Exception {
        Files.write(path, bytes);
        System.out.println("wrote " + path + " (" + bytes.length + " bytes)");
    }
}
