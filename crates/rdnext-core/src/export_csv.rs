//! Report → CSV. The laid-out report becomes a table the way the Excel export builds its sheet: texts that share a vertical
//! position form a row, texts that share a left edge form a column. Numbers are written raw (no thousands separators or
//! currency symbols, `.` as the decimal mark), dates as ISO-8601 (a plain date when it has no time of day), everything else as
//! the displayed text. UTF-8 with a byte-order mark so Excel reads Bangla and other scripts correctly; CRLF line ends (RFC 4180).
//! Shapes, pictures and chart labels are not exported; page footers are left out and the page header appears once.
//! Text that a spreadsheet would run as a formula (starting with `=`, `+`, `@`, tab or CR) gets a leading apostrophe.
use crate::dates;
use crate::layout::LayoutResult;
use crate::scene::{build, Raw, Role, SText, Vis};

const ROW_TOL: f64 = 3.0;
const COL_TOL: f64 = 4.0;

fn quote(s: &str) -> String {
    let guarded = if s.starts_with(['=', '+', '@', '\t', '\r']) { format!("'{s}") } else { s.to_string() };
    if guarded.contains([',', '"', '\n', '\r']) || guarded.starts_with(' ') || guarded.ends_with(' ') {
        format!("\"{}\"", guarded.replace('"', "\"\""))
    } else { guarded }
}

/// at most ten decimals, trailing zeros dropped: a running sum shows 43279.24, not 43279.240000000005
fn plain_number(n: f64) -> String {
    if !n.is_finite() || n.abs() >= 1e15 { return format!("{n}"); }
    let s = format!("{n:.10}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" { "0".to_string() } else { s.to_string() }
}

fn cell(t: &SText) -> String {
    match &t.raw {
        Raw::Num(n) => plain_number(*n),
        Raw::Date(ms) => {
            if ms.rem_euclid(86_400_000.0) == 0.0 { dates::iso_string(*ms).chars().take(10).collect() } else { dates::iso_string(*ms) }
        }
        Raw::Str => quote(&t.text),
    }
}

pub fn render_csv(result: &LayoutResult) -> Result<String, String> {
    let scene = build(result).map_err(|e| e.0)?;
    let mut texts: Vec<(f64, &SText)> = Vec::new();
    for (pi, page) in scene.pages.iter().enumerate() {
        for t in page.texts.iter().filter(|t| t.vis == Vis::All) {
            if t.role == Role::PageFooter || (t.role == Role::PageHeader && pi > 0) { continue; }
            if t.text.is_empty() { continue; }
            texts.push((pi as f64 * 100_000.0 + t.y, t));
        }
    }
    texts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap().then(a.1.x.partial_cmp(&b.1.x).unwrap()));

    let mut xs: Vec<f64> = texts.iter().map(|(_, t)| t.x).collect();
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut col_x: Vec<f64> = Vec::new();
    for x in xs { if col_x.last().is_none_or(|&c| x - c > COL_TOL) { col_x.push(x); } }
    let col_of = |x: f64| -> usize { col_x.iter().rposition(|&c| c <= x + COL_TOL).unwrap_or(0) };

    let mut rows: Vec<Vec<&SText>> = Vec::new();
    let mut row_start = f64::NEG_INFINITY;
    for (y, t) in &texts {
        if rows.is_empty() || y - row_start > ROW_TOL { rows.push(Vec::new()); row_start = *y; }
        rows.last_mut().unwrap().push(t);
    }

    let mut out = String::from("\u{feff}");
    for row in &rows {
        let mut cells: Vec<Option<String>> = vec![None; col_x.len()];
        for t in row {
            let c = col_of(t.x);
            if cells[c].is_none() { cells[c] = Some(cell(t)); }
        }
        let last = cells.iter().rposition(Option::is_some).unwrap_or(0);
        let line: Vec<String> = cells[..=last].iter().map(|c| c.clone().unwrap_or_default()).collect();
        out.push_str(&line.join(","));
        out.push_str("\r\n");
    }
    Ok(out)
}
