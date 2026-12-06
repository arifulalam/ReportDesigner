// dotnet run            (optional: dotnet run -- South 1000)
using System.Globalization;
using System.Text;
using ReportDesigner;

var shared = Path.Combine("..", "shared");
var report = File.ReadAllText(Path.Combine(shared, "sales.report.json"));
var rows = File.ReadAllText(Path.Combine(shared, "sales.data.json"));
// a thermal/label printer has nothing to do with the sales register above; it's a second, self-contained report
// (examples/shared/receipt.report.json, the same one templates/receipt.report.json ships as a starting point)
var receiptReport = File.ReadAllText(Path.Combine(shared, "receipt.report.json"));
var receiptRequest = "{\"report\":" + receiptReport + ",\"now\":\"2026-11-30T09:00:00Z\"}";
var region = args.Length > 0 ? args[0] : "";                       // plain names only (no quotes), as this builds JSON by hand
var min = args.Length > 1 ? double.Parse(args[1], CultureInfo.InvariantCulture) : 500;

// the request is one JSON document; ReportRequest (see docs/dotnet.md) is the typed alternative
var request = "{\"report\":" + report
    + ",\"parameters\":{\"Region\":\"" + region + "\",\"MinAmount\":" + min.ToString(CultureInfo.InvariantCulture) + "}"
    + ",\"data\":{\"sales\":" + rows + "}"
    + ",\"now\":\"2026-11-30T09:00:00Z\"}";

Directory.CreateDirectory("out");
using var engine = new ReportEngine();
void Save(string name, byte[] bytes) { File.WriteAllBytes(Path.Combine("out", name), bytes); Console.WriteLine($"wrote out/{name} ({bytes.Length} bytes)"); }
Save("sales.pdf", engine.RenderPdf(request));
Save("sales.html", Encoding.UTF8.GetBytes(engine.RenderHtml(request)));
Save("sales.xlsx", engine.RenderXlsx(request));
Save("sales.docx", engine.RenderDocx(request));
Save("sales.csv", Encoding.UTF8.GetBytes(engine.RenderCsv(request)));

// receipt printer formats: a thermal receipt (ESC/POS) and two label-printer dialects (Zebra ZPL, Eltron EPL)
Save("receipt.escpos", engine.RenderEscpos(receiptRequest));
Save("receipt.zpl", engine.RenderZpl(receiptRequest));
Save("receipt.epl", engine.RenderEpl(receiptRequest));
