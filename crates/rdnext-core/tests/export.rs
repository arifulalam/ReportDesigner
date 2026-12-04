//! Word and Excel export: the packages are valid ZIP/XML and carry the report's content.
use rdnext_core::api::{render, Output};
use rdnext_core::fonts::FontRegistry;
use std::collections::HashMap;
use std::sync::Arc;

fn le16(b: &[u8], i: usize) -> usize { u16::from_le_bytes([b[i], b[i + 1]]) as usize }
fn le32(b: &[u8], i: usize) -> usize { u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]) as usize }

/// Reads every entry via the central directory, verifying the CRC-32.
fn unzip(b: &[u8]) -> HashMap<String, Vec<u8>> {
    let eocd = (0..=b.len() - 22).rev().find(|&i| le32(b, i) == 0x0605_4b50).expect("end of central directory");
    let (n, mut p) = (le16(b, eocd + 10), le32(b, eocd + 16));
    let mut out = HashMap::new();
    for _ in 0..n {
        assert_eq!(le32(b, p), 0x0201_4b50);
        let (method, crc, csize, usize_, nlen, xlen, clen, off) = (le16(b, p + 10), le32(b, p + 16), le32(b, p + 20), le32(b, p + 24), le16(b, p + 28), le16(b, p + 30), le16(b, p + 32), le32(b, p + 42));
        let name = String::from_utf8(b[p + 46..p + 46 + nlen].to_vec()).unwrap();
        let data_at = off + 30 + le16(b, off + 26) + le16(b, off + 28);
        let raw = &b[data_at..data_at + csize];
        let data = if method == 8 { miniz_oxide::inflate::decompress_to_vec(raw).expect("inflate") } else { raw.to_vec() };
        assert_eq!(data.len(), usize_, "{name}: size");
        assert_eq!(rdnext_core::zip::crc32(&data) as usize, crc, "{name}: crc");
        out.insert(name, data);
        p += 46 + nlen + xlen + clen;
    }
    out
}

const REQ: &str = r##"{"report":{"version":"1.0","name":"T & <Co>","dataSource":"d","dataSources":[{"name":"d","type":"memory"}],
 "sections":{"reportHeader":{"height":30,"items":[{"type":"text","x":0,"y":0,"width":300,"height":20,"text":"Sales for {ReportName()}","style":{"fontSize":14,"fontWeight":"bold","color":"#1a3260"}}]},
 "pageHeader":{"height":16,"items":[{"type":"text","x":0,"y":0,"width":80,"height":14,"text":"Item"},{"type":"text","x":100,"y":0,"width":80,"height":14,"text":"Price","style":{"horizontalAlign":"right"}}]},
 "details":{"height":16,"items":[{"type":"field","x":0,"y":0,"width":80,"height":14,"value":"{Name}"},{"type":"field","x":100,"y":0,"width":80,"height":14,"value":"{Price}","style":{"horizontalAlign":"right","format":"#,##0.00"}},{"type":"field","x":200,"y":0,"width":80,"height":14,"value":"{When}","style":{"format":"yyyy-MM-dd"}}]},
 "pageFooter":{"height":14,"items":[{"type":"text","x":0,"y":0,"width":100,"height":12,"text":"footer text"}]}},
 "pageSetup":{"size":"A4","orientation":"portrait","margins":{"top":40,"right":36,"bottom":40,"left":36}}},
 "data":{"d":[{"Name":"Tea & Co <1>","Price":1234.5,"When":"2026-03-05"},{"Name":"Ünïcode বাংলা","Price":7,"When":"2026-03-06"}]},"now":"2026-11-19T12:00:00Z","format":"FORMAT"}"##;

fn make(fmt: &str) -> Vec<u8> {
    match render(&REQ.replace("FORMAT", fmt), Arc::new(FontRegistry::new())).expect("render") { Output::Xlsx(b) | Output::Docx(b) => b, _ => panic!("wrong output kind") }
}

fn well_formed(files: &HashMap<String, Vec<u8>>) {
    for (name, data) in files { roxmltree::Document::parse(std::str::from_utf8(data).unwrap_or_else(|_| panic!("{name}: utf-8"))).unwrap_or_else(|e| panic!("{name}: {e}")); }
}

#[test]
fn xlsx_has_typed_cells_formats_and_escaped_text() {
    let a = make("xlsx");
    assert_eq!(a, make("xlsx"), "output is reproducible");
    let f = unzip(&a);
    well_formed(&f);
    for part in ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"] { assert!(f.contains_key(part), "{part}"); }
    let sheet = String::from_utf8(f["xl/worksheets/sheet1.xml"].clone()).unwrap();
    assert!(sheet.contains("<v>1234.5</v>") && sheet.contains("<v>7</v>"), "prices are numbers: {sheet}");
    assert!(sheet.contains("Tea &amp; Co &lt;1&gt;") && sheet.contains("Ünïcode বাংলা"));
    assert!(sheet.contains("Sales for T &amp; &lt;Co&gt;"));
    assert!(!sheet.contains("footer text"), "page footers are not exported");
    assert_eq!(sheet.matches("Item").count(), 1, "page header appears once");
    // dates are serial numbers: 2026-03-05 = 46086
    assert!(sheet.contains("<v>46086</v>"), "{sheet}");
    let styles = String::from_utf8(f["xl/styles.xml"].clone()).unwrap();
    assert!(styles.contains("formatCode=\"#,##0.00\"") && styles.contains("formatCode=\"yyyy-mm-dd\""));
    let wb = String::from_utf8(f["xl/workbook.xml"].clone()).unwrap();
    assert!(wb.contains("name=\"T &amp; &lt;Co&gt;\""), "{wb}");
}

#[test]
fn docx_has_one_paragraph_per_page_and_editable_text() {
    let a = make("docx");
    assert_eq!(a, make("docx"));
    let f = unzip(&a);
    well_formed(&f);
    for part in ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "docProps/core.xml"] { assert!(f.contains_key(part), "{part}"); }
    let doc = String::from_utf8(f["word/document.xml"].clone()).unwrap();
    assert!(doc.contains("Tea &amp; Co &lt;1&gt;") && doc.contains("footer text") && doc.contains("1,234.50"));
    assert!(doc.contains("<w:pgSz w:w=\"11906\" w:h=\"16838\"/>"), "A4 page size");
    assert_eq!(doc.matches("<w:pageBreakBefore/>").count(), 0, "two rows fit on one page");
}

#[test]
fn docx_starts_a_new_word_page_for_every_report_page() {
    let rows: Vec<String> = (0..150).map(|i| format!("{{\"Name\":\"n{i}\",\"Price\":{i},\"When\":\"2026-01-01\"}}")).collect();
    let req = REQ.replace("FORMAT", "docx").replace("[{\"Name\":\"Tea & Co <1>\"", &format!("[{},{{\"Name\":\"Tea & Co <1>\"", rows.join(",")));
    let Ok(Output::Docx(b)) = render(&req, Arc::new(FontRegistry::new())) else { panic!() };
    let doc = String::from_utf8(unzip(&b)["word/document.xml"].clone()).unwrap();
    let breaks = doc.matches("<w:pageBreakBefore/>").count();
    assert!(breaks >= 2, "150 rows need several pages, got {} breaks", breaks);
}

#[test]
fn unknown_format_is_rejected_and_html_still_works() {
    assert!(render(&REQ.replace("FORMAT", "rtf"), Arc::new(FontRegistry::new())).is_err());
    assert!(matches!(render(&REQ.replace("FORMAT", "html"), Arc::new(FontRegistry::new())), Ok(Output::Html(_))));
}

const VIS: &str = r##"{"report":{"version":"1.0","name":"V","dataSource":"d","dataSources":[{"name":"d","type":"memory"}],
 "sections":{"details":{"height":240,"items":[
  {"type":"chart","chartType":"bar","x":0,"y":0,"width":300,"height":150,"categoryField":"Region","valueExpression":"Sum({Amount})","title":"By region"},
  {"type":"sparkline","x":0,"y":160,"width":80,"height":16,"valueField":"Amount"},
  {"type":"qrcode","x":100,"y":160,"width":60,"height":60,"value":"\"RDNX-1\""},
  {"type":"crosstab","x":180,"y":160,"rows":[{"field":"Region"}],"columns":[{"field":"Q"}],"values":[{"expression":"Sum(Amount)"}]}]}},
 "pageSetup":{"size":"A4","orientation":"portrait","margins":{"top":40,"right":36,"bottom":40,"left":36}}},
 "data":{"d":[{"Region":"East","Q":"Q1","Amount":10},{"Region":"West","Q":"Q1","Amount":25},{"Region":"East","Q":"Q2","Amount":5}]},"now":"2026-11-19T12:00:00Z","format":"FORMAT"}"##;

fn make_vis(fmt: &str) -> Vec<u8> {
    match render(&VIS.replace("FORMAT", fmt), Arc::new(FontRegistry::new())).expect("render") { Output::Xlsx(b) | Output::Docx(b) => b, _ => panic!("wrong output kind") }
}

#[test]
fn word_draws_charts_sparklines_qr_and_crosstabs() {
    let z = unzip(&make_vis("docx"));
    let doc = String::from_utf8(z["word/document.xml"].clone()).unwrap();
    assert!(doc.contains("<a:custGeom>"), "sparkline / chart curves become freeform shapes");
    assert!(doc.contains("By region"), "chart title is real text");
    assert!(!doc.contains("[bar chart]") && !doc.contains("[sparkline]") && !doc.contains("[crosstab]"), "no placeholder labels");
    assert!(doc.contains(">Q1<") && doc.contains(">East<"), "crosstab cells are text");
}

#[test]
fn excel_keeps_data_and_placeholder_notes_but_no_vector_labels() {
    let z = unzip(&make_vis("xlsx"));
    let sheet = String::from_utf8(z["xl/worksheets/sheet1.xml"].clone()).unwrap();
    let all = format!("{}{}", sheet, z.get("xl/sharedStrings.xml").map(|b| String::from_utf8_lossy(b).to_string()).unwrap_or_default());
    assert!(all.contains("[bar chart]") && all.contains("RDNX-1"), "chart note and QR value are kept for the sheet");
    assert!(!all.contains("By region"), "chart-internal labels would only clutter the sheet");
    assert!(all.contains("<v>25</v>"), "crosstab values are numbers");
}

#[test]
fn word_embeds_png_pictures_once_per_source() {
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
    let req = format!(r##"{{"report":{{"version":"1.0","name":"P","dataSource":"d","dataSources":[{{"name":"d","type":"memory"}}],
 "sections":{{"details":{{"height":50,"items":[{{"type":"image","x":0,"y":0,"width":40,"height":40,"source":"{png}"}},{{"type":"image","x":50,"y":0,"width":40,"height":40,"source":"{png}","sizing":"stretch"}}]}}}},
 "pageSetup":{{"size":"A4","orientation":"portrait","margins":{{"top":40,"right":36,"bottom":40,"left":36}}}}}},"data":{{"d":[{{"A":1}}]}},"now":"2026-11-19T12:00:00Z","format":"docx"}}"##);
    let Output::Docx(b) = render(&req, Arc::new(FontRegistry::new())).expect("render") else { panic!("not docx") };
    let z = unzip(&b);
    assert!(z.contains_key("word/media/image1.png") && !z.contains_key("word/media/image2.png"), "one media part for two uses");
    let doc = String::from_utf8(z["word/document.xml"].clone()).unwrap();
    assert_eq!(doc.matches("r:embed=\"rId1\"").count(), 2);
    assert!(String::from_utf8(z["word/_rels/document.xml.rels"].clone()).unwrap().contains("media/image1.png"));
}

#[test]
fn csv_is_a_plain_table_with_raw_numbers_and_iso_dates() {
    let Output::Csv(s) = render(&REQ.replace("FORMAT", "csv"), Arc::new(FontRegistry::new())).expect("render") else { panic!("not csv") };
    assert!(s.starts_with('\u{feff}'), "byte-order mark");
    let lines: Vec<&str> = s.trim_start_matches('\u{feff}').split("\r\n").filter(|l| !l.is_empty()).collect();
    assert_eq!(lines, ["Item,Price", "Sales for T & <Co>", "Tea & Co <1>,1234.5,2026-03-05", "Ünïcode বাংলা,7,2026-03-06"], "page header first, no page footer");
}

#[test]
fn csv_quotes_fields_and_defuses_formulas() {
    let req = r##"{"report":{"version":"1.0","name":"T","dataSource":"d","dataSources":[{"name":"d","type":"memory"}],
 "sections":{"details":{"height":16,"items":[{"type":"field","x":0,"y":0,"width":80,"height":14,"value":"{A}"},{"type":"field","x":100,"y":0,"width":80,"height":14,"value":"{B}"}]}}},
 "data":{"d":[{"A":"say \"hi\", ok","B":"=1+1"}]},"format":"csv"}"##;
    let Output::Csv(s) = render(req, Arc::new(FontRegistry::new())).expect("render") else { panic!("not csv") };
    assert_eq!(s.trim_start_matches('\u{feff}'), "\"say \"\"hi\"\", ok\",'=1+1\r\n");
}

#[test]
fn csv_numbers_drop_float_noise() {
    let req = r##"{"report":{"version":"1.0","name":"T","dataSource":"d","dataSources":[{"name":"d","type":"memory"}],
 "sections":{"details":{"height":16,"items":[{"type":"field","x":0,"y":0,"width":80,"height":14,"value":"{A}"}]}}},
 "data":{"d":[{"A":43279.240000000005},{"A":-0.0},{"A":100},{"A":0.1}]},"format":"csv"}"##;
    let Output::Csv(s) = render(req, Arc::new(FontRegistry::new())).expect("render") else { panic!("not csv") };
    assert_eq!(s.trim_start_matches('\u{feff}'), "43279.24\r\n0\r\n100\r\n0.1\r\n");
}

const RECEIPT: &str = r##"{"report":{"version":"1.0","name":"R","dataSource":"d","dataSources":[{"name":"d","type":"memory"}],
 "pageSetup":{"width":204,"height":800,"margins":{"top":0,"right":0,"bottom":0,"left":0}},
 "pos":{"cut":true},
 "sections":{
  "reportHeader":{"height":30,"items":[{"type":"text","x":0,"y":0,"width":204,"height":28,"text":"CAFÉ","style":{"fontSize":20,"fontWeight":"bold","horizontalAlign":"center"}}]},
  "details":{"height":14,"items":[
    {"type":"field","x":0,"y":0,"width":130,"height":12,"value":"{Item}"},
    {"type":"field","x":136,"y":0,"width":68,"height":12,"value":"{Price}","style":{"horizontalAlign":"right","format":"#,##0.00"}}]},
  "reportFooter":{"height":20,"items":[{"type":"line","x1":0,"y1":2,"x2":204,"y2":2},{"type":"text","x":0,"y":6,"width":204,"height":12,"text":"Total ৳ €","style":{"textDecoration":"underline"}}]}}},
 "data":{"d":[{"Item":"Tea","Price":1234.5},{"Item":"A very long item name that must wrap onto lines","Price":7}]},"format":"escpos"}"##;

#[test]
fn escpos_prints_a_receipt_grid() {
    let Output::Escpos(b) = render(RECEIPT, Arc::new(FontRegistry::new())).expect("render") else { panic!("not escpos") };
    assert_eq!(&b[..5], [0x1b, b'@', 0x1b, b't', 19], "init + code page 858");
    assert_eq!(&b[b.len() - 7..], [0x1b, b'd', 3, 0x1d, b'V', 66, 0], "feed and cut");
    let text: String = b.iter().map(|&c| c as char).collect();      // one char per byte
    // 204 pt = 48 columns; the right-aligned price ends in the last column
    assert!(text.contains(&format!("Tea{}1,234.50\n", " ".repeat(48 - 3 - 8))), "{text:?}");
    assert!(text.contains(&format!("A very long item name that must{}7.00\n", " ".repeat(48 - 31 - 4))), "{text:?}");
    assert!(text.contains("\nwrap onto lines\n"), "wrapped continuation: {text:?}");
    assert!(text.contains(&format!("\n{}\n", "-".repeat(48))), "rule");
    // title: double size and bold, centred on the 24-column grid; É is 0x90 in code page 858
    assert!(text.contains("\u{1d}!\u{11}          \u{1b}E\u{1}CAF\u{90}"), "{text:?}");
    // currency signs the printer cannot draw, underline on
    assert!(text.contains("\u{1b}-\u{1}Total Tk "), "{text:?}");
    assert!(b.contains(&0xD5), "euro sign is 0xD5");
}

#[test]
fn escpos_options_control_columns_cut_and_drawer() {
    let req = RECEIPT.replace(r#""pos":{"cut":true}"#, r#""pos":{"columns":32,"cut":false,"drawer":true}"#);
    let Output::Escpos(b) = render(&req, Arc::new(FontRegistry::new())).expect("render") else { panic!("not escpos") };
    assert_eq!(&b[5..10], [0x1b, b'p', 0, 25, 250], "drawer kick right after init");
    assert_eq!(&b[b.len() - 3..], [0x1b, b'd', 3], "no cut");
    let text: String = b.iter().map(|&c| c as char).collect();
    assert!(text.contains(&format!("\n{}\n", "-".repeat(32))));
}

#[test]
fn the_sample_receipt_renders() {
    let report = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/sample/receipt.report.json")).expect("sample receipt");
    let req = format!(r##"{{"report":{report},"data":{{"sale":[{{"Item":"Cappuccino","Qty":2,"Amount":360}},{{"Item":"Chocolate croissant with almond cream","Qty":1,"Amount":240.5}}]}},"format":"escpos"}}"##);
    let Output::Escpos(b) = render(&req, Arc::new(FontRegistry::new())).expect("render") else { panic!("not escpos") };
    let text: String = b.iter().map(|&c| c as char).collect();
    assert!(text.contains("2 x Cappuccino") && text.contains("360.00"), "{text:?}");
    assert!(text.contains("1 x Chocolate croissant with") && text.contains("almond cream"), "wrapped: {text:?}");
    assert!(text.contains("TOTAL") && text.contains("600.50"), "{text:?}");
    assert_eq!(text.matches("Item").count(), 1, "page header once: {text:?}");
}

const LINKS: &str = r##"{"report":{"version":"1.0","name":"L","dataSource":"d","dataSources":[{"name":"d","type":"memory"}],
 "sections":{"details":{"height":18,"items":[
  {"type":"field","x":0,"y":0,"width":120,"height":14,"value":"{Name}","link":"https://example.com/p?name={Name}&x=1"},
  {"type":"text","x":150,"y":0,"width":80,"height":14,"text":"Open","drill":{"report":"detail.json","parameters":{"id":"{Id}"}}},
  {"type":"text","x":260,"y":0,"width":80,"height":14,"text":"Top","link":"#top"},
  {"type":"text","x":360,"y":0,"width":80,"height":14,"text":"Evil","link":"javascript:alert(1)"}]}}},
 "data":{"d":[{"Name":"Tea","Id":7},{"Name":"Cake","Id":8}]},"format":"FORMAT"}"##;

fn make_links(fmt: &str) -> HashMap<String, Vec<u8>> {
    match render(&LINKS.replace("FORMAT", fmt), Arc::new(FontRegistry::new())).expect("render") { Output::Xlsx(b) | Output::Docx(b) => unzip(&b), _ => panic!("wrong output kind") }
}
fn text(f: &HashMap<String, Vec<u8>>, k: &str) -> String { String::from_utf8(f[k].clone()).unwrap() }

#[test]
fn excel_cells_carry_external_hyperlinks_only() {
    let f = make_links("xlsx");
    let (sheet, rels) = (text(&f, "xl/worksheets/sheet1.xml"), text(&f, "xl/worksheets/_rels/sheet1.xml.rels"));
    assert_eq!(sheet.matches("<hyperlink ").count(), 4, "two rows x (link + drill); #top and javascript: are left out");
    assert!(sheet.contains("xmlns:r="));
    assert!(rels.contains("TargetMode=\"External\"") && rels.contains("https://example.com/p?name=Tea&amp;x=1"));
    assert!(rels.contains("report=detail.json&amp;id=7") && !rels.contains("javascript"));
    well_formed(&f);
}

#[test]
fn word_text_becomes_hyperlinks_with_relationships() {
    let f = make_links("docx");
    let (doc, rels) = (text(&f, "word/document.xml"), text(&f, "word/_rels/document.xml.rels"));
    assert_eq!(doc.matches("<w:hyperlink ").count(), 4);
    assert!(rels.contains("https://example.com/p?name=Cake&amp;x=1") && rels.contains("report=detail.json&amp;id=8") && !rels.contains("javascript"));
    well_formed(&f);
}
