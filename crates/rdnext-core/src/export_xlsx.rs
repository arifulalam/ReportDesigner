//! Report → Excel (.xlsx). The laid-out report becomes one sheet: texts that share a vertical position form a row,
//! texts that share a left edge form a column. Numbers and dates stay numbers (with the item's format), so the sheet
//! can be sorted, summed and charted. Shapes, lines and pictures are not exported; page footers are left out and the
//! page header appears once, at the top.
use crate::layout::LayoutResult;
use crate::scene::{build, Raw, Role, SText};
use crate::zip::{xml_escape, ZipWriter};
use std::collections::HashMap;

const ROW_TOL: f64 = 3.0;
const COL_TOL: f64 = 4.0;

#[derive(Clone, PartialEq, Eq, Hash)]
struct StyleKey { size10: u32, bold: bool, italic: bool, underline: bool, color: Option<String>, fill: Option<String>, family: String, h: char, wrap: bool, numfmt: Option<String>, border: bool }

fn col_letters(mut c: usize) -> String {
    let mut s = Vec::new();
    loop { s.push(b'A' + (c % 26) as u8); if c < 26 { break; } c = c / 26 - 1; }
    s.reverse();
    String::from_utf8(s).unwrap()
}

fn font_name(f: Option<&str>) -> String {
    let first = f.unwrap_or("").split(',').next().unwrap_or("").trim().trim_matches(['"', '\'']).trim();
    match first.to_lowercase().as_str() { "" | "helvetica" | "sans-serif" | "arial" => "Arial".into(), "times" | "times-roman" | "serif" => "Times New Roman".into(), "courier" | "monospace" => "Courier New".into(), _ => first.to_string() }
}

/// engine format (".NET style", case-sensitive M/m) -> Excel number format
fn excel_format(fmt: &str, date: bool) -> String { if date { fmt.to_lowercase() } else { fmt.to_string() } }

fn serial(ms: f64) -> f64 { ms / 86_400_000.0 + 25_569.0 }

struct Cell { col: usize, text: String, raw: Raw, style: usize, span_to: usize, link: String }

pub fn render_xlsx(result: &LayoutResult) -> Result<Vec<u8>, String> {
    let scene = build(result).map_err(|e| e.0)?;
    // collect texts in reading order; the first page header only, no page footers
    let mut texts: Vec<(f64, &SText)> = Vec::new();
    for (pi, page) in scene.pages.iter().enumerate() {
        for t in page.texts.iter().filter(|t| t.vis != crate::scene::Vis::DocOnly) {
            if t.role == Role::PageFooter || (t.role == Role::PageHeader && pi > 0) { continue; }
            if t.text.is_empty() && !t.bordered && t.fill.is_none() { continue; }
            texts.push((pi as f64 * 100_000.0 + t.y, t));
        }
    }
    texts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap().then(a.1.x.partial_cmp(&b.1.x).unwrap()));

    // columns: cluster the left edges
    let mut xs: Vec<f64> = texts.iter().map(|(_, t)| t.x).collect();
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut col_x: Vec<f64> = Vec::new();
    for x in xs { if col_x.last().is_none_or(|&c| x - c > COL_TOL) { col_x.push(x); } }
    let col_of = |x: f64| -> usize { col_x.iter().rposition(|&c| c <= x + COL_TOL).unwrap_or(0) };

    // rows: cluster the vertical positions
    let mut rows: Vec<Vec<&SText>> = Vec::new();
    let mut row_start = f64::NEG_INFINITY;
    for (y, t) in &texts {
        if rows.is_empty() || y - row_start > ROW_TOL { rows.push(Vec::new()); row_start = *y; }
        rows.last_mut().unwrap().push(t);
    }

    // styles
    let mut keys: Vec<StyleKey> = Vec::new();
    let mut ids: HashMap<StyleKey, usize> = HashMap::new();
    let mut style_of = |t: &SText| -> usize {
        let (numfmt, _) = match &t.raw {
            Raw::Num(_) => (t.format.as_ref().map(|f| excel_format(f, false)), false),
            Raw::Date(_) => (Some(t.format.as_ref().map(|f| excel_format(f, true)).unwrap_or_else(|| "yyyy-mm-dd".into())), true),
            Raw::Str => (None, false),
        };
        let h = if matches!(t.raw, Raw::Str) { t.align } else if t.align == 'l' && !t.text.is_empty() { 'r' } else { t.align };
        let key = StyleKey { size10: (t.size * 10.0).round() as u32, bold: t.bold, italic: t.italic, underline: t.underline, color: t.color.clone(), fill: t.fill.clone(), family: font_name(t.family.as_deref()), h, wrap: t.wrap, numfmt, border: t.bordered };
        if let Some(&i) = ids.get(&key) { return i; }
        keys.push(key.clone()); let i = keys.len(); ids.insert(key, i); i // 0 is the default style
    };

    // cells
    let mut sheet_rows: Vec<(f64, Vec<Cell>)> = Vec::new();
    let mut merges: Vec<String> = Vec::new();
    let mut max_w: Vec<f64> = vec![0.0; col_x.len()];
    let mut numeric: Vec<bool> = vec![false; col_x.len()];
    for (ri, row) in rows.iter().enumerate() {
        let mut cells: Vec<Cell> = Vec::new();
        let mut height: f64 = 15.0;
        for t in row {
            let c = col_of(t.x);
            if cells.iter().any(|x| x.col == c) { continue; }
            let style = style_of(t);
            let lines = if t.wrap { t.text.matches('\n').count() as f64 + 1.0 } else { 1.0 };
            height = height.max(t.size * 1.35 * lines + 3.0).min(400.0);
            max_w[c] = max_w[c].max(t.w);
            if !matches!(t.raw, Raw::Str) { numeric[c] = true; }
            let right = t.x + t.w;
            let mut span_to = c;
            // only wrapping text needs a merged range; other text overflows into empty neighbours by itself, and merged cells would get in the way of sorting and filtering
            while t.wrap && span_to + 1 < col_x.len() && col_x[span_to + 1] < right - COL_TOL && !row.iter().any(|o| col_of(o.x) == span_to + 1) { span_to += 1; }
            cells.push(Cell { col: c, text: t.text.clone(), raw: t.raw.clone(), style, span_to, link: if t.link.starts_with('#') { String::new() } else { t.link.clone() } });
        }
        cells.sort_by_key(|c| c.col);
        for c in &cells { if c.span_to > c.col { merges.push(format!("{}{}:{}{}", col_letters(c.col), ri + 1, col_letters(c.span_to), ri + 1)); } }
        sheet_rows.push((height, cells));
    }

    // column widths in Excel character units (~5.25 pt each)
    let widths: Vec<f64> = (0..col_x.len()).map(|i| {
        let gap = if i + 1 < col_x.len() { col_x[i + 1] - col_x[i] } else { max_w[i] };
        // a column that holds numbers or dates must be wide enough to show them (otherwise Excel prints ####)
        let pt = if numeric[i] { gap.max(max_w[i].min(70.0)) } else { gap };
        ((pt - 1.0) / 5.25 + 0.7).clamp(3.0, 120.0)
    }).collect();

    // ---- XML parts
    let mut sheet = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">");
    sheet.push_str("<sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr>");
    let last_col = col_x.len().max(1) - 1;
    sheet.push_str(&format!("<dimension ref=\"A1:{}{}\"/>", col_letters(last_col), sheet_rows.len().max(1)));
    sheet.push_str("<sheetViews><sheetView showGridLines=\"0\" workbookViewId=\"0\"/></sheetViews><sheetFormatPr defaultRowHeight=\"15\"/>");
    if !col_x.is_empty() {
        sheet.push_str("<cols>");
        for (i, w) in widths.iter().enumerate() { sheet.push_str(&format!("<col min=\"{0}\" max=\"{0}\" width=\"{1:.2}\" customWidth=\"1\"/>", i + 1, w)); }
        sheet.push_str("</cols>");
    }
    sheet.push_str("<sheetData>");
    for (ri, (h, cells)) in sheet_rows.iter().enumerate() {
        sheet.push_str(&format!("<row r=\"{}\" ht=\"{:.2}\" customHeight=\"1\">", ri + 1, h));
        for c in cells {
            let r = format!("{}{}", col_letters(c.col), ri + 1);
            match &c.raw {
                Raw::Num(n) => sheet.push_str(&format!("<c r=\"{r}\" s=\"{}\"><v>{}</v></c>", c.style, n)),
                Raw::Date(ms) => sheet.push_str(&format!("<c r=\"{r}\" s=\"{}\"><v>{}</v></c>", c.style, serial(*ms))),
                Raw::Str if c.text.is_empty() => sheet.push_str(&format!("<c r=\"{r}\" s=\"{}\"/>", c.style)),
                Raw::Str => sheet.push_str(&format!("<c r=\"{r}\" s=\"{}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", c.style, xml_escape(&c.text))),
            }
            // keep merged ranges well-formed: the cells the range covers must exist and carry the same style
            for k in c.col + 1..=c.span_to { sheet.push_str(&format!("<c r=\"{}{}\" s=\"{}\"/>", col_letters(k), ri + 1, c.style)); }
        }
        sheet.push_str("</row>");
    }
    sheet.push_str("</sheetData>");
    if !merges.is_empty() {
        sheet.push_str(&format!("<mergeCells count=\"{}\">", merges.len()));
        for m in &merges { sheet.push_str(&format!("<mergeCell ref=\"{m}\"/>")); }
        sheet.push_str("</mergeCells>");
    }
    // external hyperlinks (relationship ids rIdL1, rIdL2, ...); internal #bookmark links have no target in a sheet
    let mut link_rels = String::new();
    {
        let mut hl = String::new();
        let mut n = 0;
        for (ri, (_, cells)) in sheet_rows.iter().enumerate() {
            for c in cells.iter().filter(|c| !c.link.is_empty()) {
                n += 1;
                hl.push_str(&format!("<hyperlink ref=\"{}{}\" r:id=\"rIdL{n}\"/>", col_letters(c.col), ri + 1));
                link_rels.push_str(&format!("<Relationship Id=\"rIdL{n}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"{}\" TargetMode=\"External\"/>", xml_escape(&c.link)));
            }
        }
        if n > 0 { sheet.push_str(&format!("<hyperlinks>{hl}</hyperlinks>")); }
    }
    let landscape = scene.width > scene.height;
    sheet.push_str(&format!("<pageMargins left=\"0.5\" right=\"0.5\" top=\"0.6\" bottom=\"0.6\" header=\"0.3\" footer=\"0.3\"/><pageSetup orientation=\"{}\" fitToWidth=\"1\" fitToHeight=\"0\"/></worksheet>", if landscape { "landscape" } else { "portrait" }));

    // styles: fonts / fills / borders / number formats / cellXfs (index 0 = default)
    let mut fonts = vec![String::from("<font><sz val=\"10\"/><name val=\"Arial\"/></font>")];
    let mut fills = vec![String::from("<fill><patternFill patternType=\"none\"/></fill>"), String::from("<fill><patternFill patternType=\"gray125\"/></fill>")];
    let mut numfmts: Vec<String> = Vec::new();
    let mut xfs = vec![String::from("<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>")];
    for k in &keys {
        let mut f = String::from("<font>");
        if k.bold { f.push_str("<b/>"); }
        if k.italic { f.push_str("<i/>"); }
        if k.underline { f.push_str("<u/>"); }
        f.push_str(&format!("<sz val=\"{}\"/>", k.size10 as f64 / 10.0));
        if let Some(c) = &k.color { f.push_str(&format!("<color rgb=\"FF{c}\"/>")); }
        f.push_str(&format!("<name val=\"{}\"/></font>", xml_escape(&k.family)));
        let font_id = match fonts.iter().position(|x| *x == f) { Some(i) => i, None => { fonts.push(f); fonts.len() - 1 } };
        let fill_id = match &k.fill {
            None => 0,
            Some(c) => { let f = format!("<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF{c}\"/><bgColor indexed=\"64\"/></patternFill></fill>"); match fills.iter().position(|x| *x == f) { Some(i) => i, None => { fills.push(f); fills.len() - 1 } } }
        };
        let numfmt_id = match &k.numfmt {
            None => 0,
            Some(f) => { let i = match numfmts.iter().position(|x| x == f) { Some(i) => i, None => { numfmts.push(f.clone()); numfmts.len() - 1 } }; 164 + i }
        };
        let h = match k.h { 'r' => "right", 'c' => "center", _ => "left" };
        xfs.push(format!("<xf numFmtId=\"{numfmt_id}\" fontId=\"{font_id}\" fillId=\"{fill_id}\" borderId=\"{}\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\" applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment horizontal=\"{h}\" vertical=\"top\"{}/></xf>", k.border as u8, if k.wrap { " wrapText=\"1\"" } else { "" }));
    }
    let mut styles = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">");
    if !numfmts.is_empty() {
        styles.push_str(&format!("<numFmts count=\"{}\">", numfmts.len()));
        for (i, f) in numfmts.iter().enumerate() { styles.push_str(&format!("<numFmt numFmtId=\"{}\" formatCode=\"{}\"/>", 164 + i, xml_escape(f))); }
        styles.push_str("</numFmts>");
    }
    styles.push_str(&format!("<fonts count=\"{}\">{}</fonts><fills count=\"{}\">{}</fills>", fonts.len(), fonts.concat(), fills.len(), fills.concat()));
    styles.push_str("<borders count=\"2\"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style=\"thin\"><color auto=\"1\"/></left><right style=\"thin\"><color auto=\"1\"/></right><top style=\"thin\"><color auto=\"1\"/></top><bottom style=\"thin\"><color auto=\"1\"/></bottom><diagonal/></border></borders>");
    styles.push_str("<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>");
    styles.push_str(&format!("<cellXfs count=\"{}\">{}</cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>", xfs.len(), xfs.concat()));

    let sheet_name: String = scene.title.chars().filter(|c| !"[]:*?/\\".contains(*c)).take(31).collect();
    let sheet_name = if sheet_name.trim().is_empty() { "Report".to_string() } else { sheet_name };

    let mut z = ZipWriter::new();
    z.add("[Content_Types].xml", b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/></Types>");
    z.add("_rels/.rels", b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>");
    z.add("xl/workbook.xml", format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"{}\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>", xml_escape(&sheet_name)).as_bytes());
    z.add("xl/_rels/workbook.xml.rels", b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>");
    z.add("xl/styles.xml", styles.as_bytes());
    z.add("xl/worksheets/sheet1.xml", sheet.as_bytes());
    if !link_rels.is_empty() {
        z.add("xl/worksheets/_rels/sheet1.xml.rels", format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{link_rels}</Relationships>").as_bytes());
    }
    Ok(z.finish())
}
