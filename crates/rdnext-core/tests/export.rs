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
