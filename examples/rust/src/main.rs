//! cargo run            (optional: cargo run -- South 1000)
use reportdesigner::{Engine, Request};
use std::fs;

fn main() -> Result<(), reportdesigner::Error> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let region = args.first().cloned().unwrap_or_default();            // plain names only (no quotes), as this builds JSON by hand
    let min: f64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(500.0);

    let report = fs::read_to_string("../shared/sales.report.json").expect("report");
    let rows = fs::read_to_string("../shared/sales.data.json").expect("data");
    // a thermal/label printer has nothing to do with the sales register above; it's a second, self-contained report
    // (examples/shared/receipt.report.json, the same one templates/receipt.report.json ships as a starting point)
    let receipt_report = fs::read_to_string("../shared/receipt.report.json").expect("receipt");
    let receipt_json = format!(r#"{{"report":{receipt_report},"now":"2026-11-30T09:00:00Z"}}"#);
    let receipt_request = Request::from_json(&receipt_json)?;
    // the request is one JSON document; Request::new(..).parameter(..).data(..) (see docs/rust.md) is the typed alternative
    let json = format!(
        r#"{{"report":{report},"parameters":{{"Region":"{region}","MinAmount":{min}}},"data":{{"sales":{rows}}},"now":"2026-11-30T09:00:00Z"}}"#
    );
    let request = Request::from_json(&json)?;

    let engine = Engine::new();
    fs::create_dir_all("out").expect("out dir");
    let save = |name: &str, bytes: Vec<u8>| {
        fs::write(format!("out/{name}"), &bytes).expect("write");
        println!("wrote out/{name} ({} bytes)", bytes.len());
    };
    save("sales.pdf", engine.render_pdf(&request)?);
    save("sales.html", engine.render_html(&request)?.into_bytes());
    save("sales.xlsx", engine.render_xlsx(&request)?);
    save("sales.docx", engine.render_docx(&request)?);
    save("sales.csv", engine.render_csv(&request)?.into_bytes());

    // receipt printer formats: a thermal receipt (ESC/POS) and two label-printer dialects (Zebra ZPL, Eltron EPL)
    save("receipt.escpos", engine.render_escpos(&receipt_request)?);
    save("receipt.zpl", engine.render_zpl(&receipt_request)?);
    save("receipt.epl", engine.render_epl(&receipt_request)?);
    Ok(())
}
