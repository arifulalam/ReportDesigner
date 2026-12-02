//! Report → ESC/POS bytes for thermal receipt printers (Epson TM, Star in ESC/POS mode, Xprinter, most 58 mm and 80 mm models).
//! The laid-out report is flattened to a character grid: texts that share a vertical position form a line, a text starts at the
//! column its left edge falls on (one column is 12 printer dots, 4.256 pt) and is aligned inside its box, text wraps inside its box (numbers and dates are cut to it). Bold and underline are kept; a line whose largest text is 18 pt or more prints in
//! double width and height. A horizontal line at least 40 % of the width becomes a row of `-` (`=` when it is 2 pt or thicker).
//! The page header prints once, the page footer once at the end; pages run together as one continuous receipt and end with a cut.
//! Text is sent in code page 858 (Western European with the euro sign); other characters become `?` (the taka and rupee signs
//! become `Tk` and `Rs`). Pictures, charts, barcodes and Bangla or other complex scripts are not printed.
use crate::draw::page_metrics;
use crate::layout::LayoutResult;
use crate::scene::{build, Raw, Role, SText, Vis};

/// printer dots per column (font A) and dots per point at 203 dpi
const PITCH_PT: f64 = 12.0 * 72.0 / 203.0;
const ROW_TOL: f64 = 3.0;
const LINE_PT: f64 = 12.0;
const BIG_PT: f64 = 18.0;

/// code page 858 for 0x80..=0xFF
const CP858: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈ€ÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u{ad}±‗¾¶§÷¸°¨·¹³²■\u{a0}";

fn encode_char(c: char, out: &mut Vec<u8>) {
    match c {
        '\u{20}'..='\u{7e}' => out.push(c as u8),
        '\u{a0}' | '\u{2009}' | '\u{202f}' | '\t' => out.push(b' '),
        '\u{2018}' | '\u{2019}' => out.push(b'\''),
        '\u{201c}' | '\u{201d}' => out.push(b'"'),
        '\u{2013}' | '\u{2014}' => out.push(b'-'),
        '\u{2026}' => out.extend_from_slice(b"..."),
        '\u{9f3}' => out.extend_from_slice(b"Tk"),
        '\u{20b9}' => out.extend_from_slice(b"Rs"),
        _ => match CP858.chars().position(|x| x == c) { Some(i) => out.push(0x80 + i as u8), None => out.push(b'?') },
    }
}

#[derive(Clone, Copy)]
struct Cell { ch: char, bold: bool, under: bool }
const BLANK: Cell = Cell { ch: ' ', bold: false, under: false };

/// visible width of a char in columns: combining marks and zero-width characters take none
fn cols_of(c: char) -> usize { if matches!(c, '\u{200b}'..='\u{200f}' | '\u{300}'..='\u{36f}') { 0 } else { 1 } }

fn wrap(text: &str, width: usize) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for para in text.split('\n') {
        let mut cur = String::new();
        for word in para.split(' ') {
            let mut word = word.to_string();
            while word.chars().count() > width {           // a word longer than the box is broken
                if !cur.is_empty() { lines.push(std::mem::take(&mut cur)); }
                let head: String = word.chars().take(width).collect();
                word = word.chars().skip(width).collect();
                lines.push(head);
            }
            if cur.is_empty() { cur = word; }
            else if cur.chars().count() + 1 + word.chars().count() <= width { cur.push(' '); cur.push_str(&word); }
            else { lines.push(std::mem::replace(&mut cur, word)); }
        }
        lines.push(cur);
    }
    lines
}

enum Row<'a> { Rule(char), Texts(Vec<&'a SText>) }

pub fn render_escpos(result: &LayoutResult) -> Result<Vec<u8>, String> {
    let scene = build(result).map_err(|e| e.0)?;
    let m = page_metrics(&result.def);
    let pos = result.def.pos.clone().unwrap_or_default();
    let columns = pos.columns.map_or_else(|| (m.content_width / PITCH_PT).round() as usize, |c| c as usize).clamp(16, 96);
    let cut = pos.cut.unwrap_or(true);
    let last = scene.pages.len().saturating_sub(1);

    // gather rows: (page, y, row)
    let mut items: Vec<(usize, f64, f64, Row)> = Vec::new();   // page, top, bottom, row
    for (pi, page) in scene.pages.iter().enumerate() {
        let mut texts: Vec<&SText> = page.texts.iter()
            .filter(|t| t.vis == Vis::All && !t.text.is_empty() && !(t.role == Role::PageHeader && pi > 0) && !(t.role == Role::PageFooter && pi != last))
            .collect();
        texts.sort_by(|a, b| a.y.partial_cmp(&b.y).unwrap().then(a.x.partial_cmp(&b.x).unwrap()));
        let mut rows: Vec<(f64, f64, Row)> = Vec::new();
        let mut start = f64::NEG_INFINITY;
        for t in texts {
            if rows.is_empty() || t.y - start > ROW_TOL { rows.push((t.y, t.y + t.h, Row::Texts(Vec::new()))); start = t.y; }
            let r = rows.last_mut().unwrap();
            r.1 = r.1.max(t.y + t.h);
            if let Row::Texts(v) = &mut r.2 { v.push(t); }
        }
        for l in &page.lines {
            if (l.y1 - l.y2).abs() < 0.5 && (l.x2 - l.x1).abs() >= m.content_width * 0.4 {
                rows.push((l.y1, l.y1 + 1.0, Row::Rule(if l.w >= 2.0 { '=' } else { '-' })));
            }
        }
        rows.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        for (top, bottom, row) in rows { items.push((pi, top, bottom, row)); }
    }

    let mut out: Vec<u8> = vec![0x1b, b'@', 0x1b, b't', 19];
    if pos.drawer == Some(true) { out.extend_from_slice(&[0x1b, b'p', 0, 25, 250]); }
    let (mut prev_page, mut prev_bottom) = (usize::MAX, 0.0f64);
    for (pi, top, bottom, row) in &items {
        if *pi == prev_page {
            let blanks = (((top - prev_bottom) / LINE_PT).floor().max(0.0) as usize).min(3);
            out.extend(std::iter::repeat_n(b'\n', blanks));
        }
        (prev_page, prev_bottom) = (*pi, *bottom);
        match row {
            Row::Rule(c) => { out.extend(std::iter::repeat_n(*c as u8, columns)); out.push(b'\n'); }
            Row::Texts(texts) => {
                let big = texts.iter().any(|t| t.size >= BIG_PT);
                let (grid, pitch) = if big { (columns / 2, PITCH_PT * 2.0) } else { (columns, PITCH_PT) };
                let mut lines: Vec<Vec<Cell>> = vec![vec![BLANK; grid]];
                for t in texts {
                    let col0 = (((t.x - m.margin_left) / pitch).round().max(0.0) as usize).min(grid.saturating_sub(1));
                    let width = ((t.w / pitch).round().max(1.0) as usize).min(grid - col0);
                    let parts = if matches!(t.raw, Raw::Str) { wrap(&t.text, width) } else { vec![t.text.replace('\n', " ")] };
                    for (li, part) in parts.iter().enumerate() {
                        while lines.len() <= li { lines.push(vec![BLANK; grid]); }
                        let chars: Vec<char> = part.chars().take(width + part.chars().filter(|c| cols_of(*c) == 0).count()).collect();
                        let len: usize = chars.iter().map(|c| cols_of(*c)).sum::<usize>().min(width);
                        let start = col0 + match t.align { 'r' => width - len, 'c' => (width - len) / 2, _ => 0 };
                        let mut c = start;
                        for ch in chars {
                            if cols_of(ch) == 0 { continue; }
                            if c >= col0 + width || c >= grid { break; }
                            lines[li][c] = Cell { ch, bold: t.bold, under: t.underline };
                            c += 1;
                        }
                    }
                }
                if big { out.extend_from_slice(&[0x1d, b'!', 0x11]); }
                for line in lines {
                    let end = line.iter().rposition(|c| c.ch != ' ' || c.under).map_or(0, |i| i + 1);
                    let (mut bold, mut under) = (false, false);
                    for c in &line[..end] {
                        if c.bold != bold { out.extend_from_slice(&[0x1b, b'E', c.bold as u8]); bold = c.bold; }
                        if c.under != under { out.extend_from_slice(&[0x1b, b'-', c.under as u8]); under = c.under; }
                        encode_char(c.ch, &mut out);
                    }
                    if bold { out.extend_from_slice(&[0x1b, b'E', 0]); }
                    if under { out.extend_from_slice(&[0x1b, b'-', 0]); }
                    out.push(b'\n');
                }
                if big { out.extend_from_slice(&[0x1d, b'!', 0]); }
            }
        }
    }
    if cut { out.extend_from_slice(&[0x1b, b'd', 3, 0x1d, b'V', 66, 0]); } else { out.extend_from_slice(&[0x1b, b'd', 3]); }
    Ok(out)
}
