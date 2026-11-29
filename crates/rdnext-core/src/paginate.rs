//! Pagination (port of paginate.ts): flows bands into pages using estimated band heights.
use crate::draw::page_metrics;
use crate::layout::{Band, BandType, LayoutResult, MaterializedItem, SectionRef};
use crate::schema::{Item, Padding};
use crate::value::Value;
use std::sync::Arc;

/// Stacked height of a resolved subreport: drawn 1:1 in an item-width box, nothing scaled.
pub fn subreport_height(sub: &LayoutResult) -> f64 {
    let mut total = 0.0;
    for b in &sub.bands {
        let Some(section) = sub.section(b.section) else { continue };
        let mut h = section.height.unwrap_or(0.0);
        for mi in &b.items {
            if let Some(it) = section.items.get(mi.index) {
                let base = it.base();
                h = h.max(base.y.unwrap_or(0.0) + base.height.unwrap_or(0.0));
            }
        }
        total += h;
    }
    total.max(1.0)
}

fn line_height(font_size: f64) -> f64 { font_size * 1.35 }

/// Estimated band height in pt (declared section height, grown by items that overflow it).
pub fn estimate_band_height(result: &LayoutResult, band: &Band) -> f64 {
    let Some(section) = result.section(band.section) else { return 0.0 };
    let declared = section.height.unwrap_or(0.0);
    let mut max_bottom = declared;
    for mi in &band.items {
        let Some(it) = section.items.get(mi.index) else { continue };
        let base = it.base();
        let top = base.y.unwrap_or(0.0);
        let mut h = base.height.unwrap_or(0.0);
        if let (Item::Subreport { .. }, Some(sub)) = (it, &mi.sub) { h = subreport_height(sub); }
        if matches!(it, Item::Text { .. } | Item::Field { .. }) && (h == 0.0 || section.can_grow != Some(false)) {
            let font_size = base.style.as_ref().and_then(|s| s.font_size).unwrap_or(10.0);
            if let Item::Text { text, .. } = it {
                let w = base.width.unwrap_or(400.0);
                let chars_per_line = 8f64.max((w / (font_size * 0.55)).floor());
                let lines = 1f64.max((text.encode_utf16().count() as f64 / chars_per_line).ceil());
                h = lines * line_height(font_size);
            }
        }
        max_bottom = max_bottom.max(top + h);
    }
    let pad = match section.style.as_ref().and_then(|s| s.padding.as_ref()) {
        Some(Padding::Sides(p)) => p[0] + p[2],
        Some(Padding::All(p)) => p * 2.0,
        None => 0.0,
    };
    declared.max(max_bottom) + pad
}

pub struct Page {
    pub number: usize,
    /// indices into `LayoutResult::bands`
    pub bands: Vec<usize>,
    /// extra space (pt) above the last band when it is printed at the bottom of the page
    pub gap: f64,
    /// column mode only: number of bands in each row of `bands` (empty = one band per row)
    pub rows: Vec<usize>,
    /// page number shown by PageNum()/TotalPages() in headers and footers (restarts after a resetPageNumber group)
    pub page_num: usize,
    pub page_total: usize,
    /// a resetPageNumber group header starts this page
    pub resets: bool,
    pub page_header: Option<Band>,
    pub page_footer: Option<Band>,
}

pub struct ColumnSpec { pub count: usize, pub gap: f64, pub width: f64 }

/// Column geometry for a report: `count` 1 means a plain single-column flow.
pub fn column_spec(def: &crate::schema::ReportDef, content_width: f64) -> ColumnSpec {
    let c = def.page_setup.as_ref().and_then(|p| p.columns.as_ref());
    let count = c.map_or(1, |c| c.count.max(1) as usize);
    let gap = if count > 1 { c.and_then(|c| c.gap).unwrap_or(0.0).max(0.0) } else { 0.0 };
    ColumnSpec { count, gap, width: (content_width - gap * (count as f64 - 1.0)) / count as f64 }
}

/// A page's bands split into rows (one band per row unless column mode packed several side by side).
pub fn page_rows(page: &Page) -> Vec<Vec<usize>> {
    if page.rows.is_empty() { return page.bands.iter().map(|&b| vec![b]).collect(); }
    let mut out = vec![];
    let mut i = 0;
    for &n in &page.rows { out.push(page.bands[i..i + n].to_vec()); i += n; }
    out
}

pub struct Paginated { pub pages: Vec<Page>, pub total_pages: usize, pub heights: Vec<f64> }

fn numbering_ctx(result: &LayoutResult, page: usize, total: usize) -> crate::expression::EvalContext {
    let mut ctx = result.bands.first().map(|b| b.ctx.clone()).unwrap_or_default();
    ctx.rows = Some(Arc::new(vec![]));
    let mut vars = match &ctx.variables { Some(Value::Object(m)) => (**m).clone(), _ => Default::default() };
    vars.insert("__pageNum".into(), Value::Num(page as f64));
    vars.insert("__totalPages".into(), Value::Num(total as f64));
    ctx.variables = Some(Value::Object(Arc::new(vars)));
    ctx
}

pub fn paginate(result: &LayoutResult) -> Paginated {
    let m = page_metrics(&result.def);
    let header_def = result.def.sections.page_header.as_ref();
    let footer_def = result.def.sections.page_footer.as_ref();
    let usable = m.content_height - header_def.and_then(|s| s.height).unwrap_or(0.0) - footer_def.and_then(|s| s.height).unwrap_or(0.0);

    let content: Vec<usize> = result.bands.iter().enumerate().filter(|(_, b)| !matches!(b.kind, BandType::PageHeader | BandType::PageFooter)).map(|(i, _)| i).collect();
    let heights: Vec<f64> = content.iter().map(|&i| estimate_band_height(result, &result.bands[i])).collect();

    let must_pair = |b: &Band| -> bool {
        if b.kind != BandType::GroupHeader { return false; }
        if result.section(b.section).is_some_and(|s| s.keep_together == Some(true)) { return true; }
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == b.group_name).and_then(|g| g.keep_together).unwrap_or(false)
    };

    let mut pages: Vec<Page> = vec![];
    let cols = column_spec(&result.def, m.content_width);
    let column_mode = cols.count > 1;
    // column mode: consecutive details bands are packed into rows of up to `count`; a row is as tall as its tallest band
    let mut units: Vec<Vec<usize>> = vec![];   // positions in `content`
    for (k, &bi) in content.iter().enumerate() {
        let b = &result.bands[bi];
        let fits = column_mode && b.kind == BandType::Details && !result.section(b.section).is_some_and(|s| s.new_page_before == Some(true))
            && units.last().is_some_and(|u| result.bands[content[u[0]]].kind == BandType::Details && u.len() < cols.count);
        if fits { units.last_mut().unwrap().push(k); } else { units.push(vec![k]); }
    }
    let unit_h: Vec<f64> = units.iter().map(|u| u.iter().map(|&k| heights[k]).fold(0.0, f64::max)).collect();
    let mut current: Vec<usize> = vec![];
    let mut rows: Vec<usize> = vec![];
    let mut resets = false;
    let mut used = 0.0;
    let mut gap = 0.0_f64;
    let flush = |current: &mut Vec<usize>, rows: &mut Vec<usize>, resets: &mut bool, used: &mut f64, pages: &mut Vec<Page>, gap: &mut f64| {
        if !current.is_empty() { let n = pages.len() + 1; pages.push(Page { number: n, bands: std::mem::take(current), gap: *gap, rows: { let r = std::mem::take(rows); if column_mode { r } else { vec![] } }, page_num: 0, page_total: 0, resets: std::mem::take(resets), page_header: None, page_footer: None }); *used = 0.0; } else { rows.clear(); }
        *gap = 0.0;
    };
    // groups whose header is open (printed, footer not yet reached); those flagged repeatHeader are printed again on every new page
    let mut open: Vec<(usize, usize)> = vec![];   // (group level, band index of its header)
    let height_of: std::collections::HashMap<usize, f64> = content.iter().copied().zip(heights.iter().copied()).collect();
    let resets_numbering = |hb: &Band| -> bool {
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == hb.group_name).and_then(|g| g.reset_page_number).unwrap_or(false)
    };
    let repeats = |hb: &Band| -> bool {
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == hb.group_name).and_then(|g| g.repeat_header).unwrap_or(false)
    };
    for (ui, unit) in units.iter().enumerate() {
        let bi = content[unit[0]];
        let b = &result.bands[bi];
        let h = unit_h[ui];
        let section = result.section(b.section);
        let resets_here = b.kind == BandType::GroupHeader && resets_numbering(b);
        if (section.is_some_and(|s| s.new_page_before == Some(true)) || resets_here) && !current.is_empty() { flush(&mut current, &mut rows, &mut resets, &mut used, &mut pages, &mut gap); }
        let pair = if must_pair(b) { unit_h.get(ui + 1).copied().unwrap_or(0.0) } else { 0.0 };
        if used + (h + pair) > usable && !current.is_empty() { flush(&mut current, &mut rows, &mut resets, &mut used, &mut pages, &mut gap); }
        if current.is_empty() && !pages.is_empty() {
            for &(level, hi) in &open {
                if !repeats(&result.bands[hi]) { continue; }
                if b.kind == BandType::GroupHeader && level >= b.group_level.unwrap_or(0) { continue; }
                current.push(hi);
                rows.push(1);
                used += height_of[&hi];
            }
        }
        if resets_here { resets = true; }
        for &k in unit { current.push(content[k]); }
        rows.push(unit.len());
        used += h;
        match b.kind {
            BandType::GroupHeader => { let l = b.group_level.unwrap_or(0); open.retain(|&(x, _)| x < l); open.push((l, bi)); }
            BandType::GroupFooter => { let l = b.group_level.unwrap_or(0); open.retain(|&(x, _)| x < l); }
            _ => {}
        }
        if section.is_some_and(|s| s.print_at_bottom == Some(true)) { gap = (usable - used).max(0.0); flush(&mut current, &mut rows, &mut resets, &mut used, &mut pages, &mut gap); continue; }
        if section.is_some_and(|s| s.new_page_after == Some(true)) { flush(&mut current, &mut rows, &mut resets, &mut used, &mut pages, &mut gap); }
    }
    flush(&mut current, &mut rows, &mut resets, &mut used, &mut pages, &mut gap);
    if pages.is_empty() { pages.push(Page { number: 1, bands: vec![], gap: 0.0, rows: vec![], page_num: 1, page_total: 1, resets: false, page_header: None, page_footer: None }); }

    let total = pages.len();
    let starts: Vec<usize> = (0..pages.len()).filter(|&i| i == 0 || pages[i].resets).collect();
    for (k, &st) in starts.iter().enumerate() {
        let end = starts.get(k + 1).copied().unwrap_or(pages.len());
        for i in st..end { pages[i].page_num = i - st + 1; pages[i].page_total = end - st; }
    }
    for page in pages.iter_mut() {
        let mk = |kind: BandType, sref: SectionRef, def: Option<&crate::schema::Section>| -> Option<Band> {
            let section = def?;
            let ctx = numbering_ctx(result, page.page_num, page.page_total);
            let items = (0..section.items.len()).map(|index| MaterializedItem { index, ctx: ctx.clone(), sub: None }).collect();
            Some(Band { kind, section: sref, group_name: None, group_value: None, group_level: None, row_index: None, items, ctx })
        };
        page.page_header = mk(BandType::PageHeader, SectionRef::PageHeader, header_def);
        page.page_footer = mk(BandType::PageFooter, SectionRef::PageFooter, footer_def);
    }
    Paginated { pages, total_pages: total, heights }
}
