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
    pub page_header: Option<Band>,
    pub page_footer: Option<Band>,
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
    let mut current: Vec<usize> = vec![];
    let mut used = 0.0;
    let mut gap = 0.0_f64;
    let flush = |current: &mut Vec<usize>, used: &mut f64, pages: &mut Vec<Page>, gap: &mut f64| {
        if !current.is_empty() { let n = pages.len() + 1; pages.push(Page { number: n, bands: std::mem::take(current), gap: *gap, page_header: None, page_footer: None }); *used = 0.0; }
        *gap = 0.0;
    };
    // groups whose header is open (printed, footer not yet reached); those flagged repeatHeader are printed again on every new page
    let mut open: Vec<(usize, usize)> = vec![];   // (group level, band index of its header)
    let height_of: std::collections::HashMap<usize, f64> = content.iter().copied().zip(heights.iter().copied()).collect();
    let repeats = |hb: &Band| -> bool {
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == hb.group_name).and_then(|g| g.repeat_header).unwrap_or(false)
    };
    for (k, &bi) in content.iter().enumerate() {
        let b = &result.bands[bi];
        let h = heights[k];
        let section = result.section(b.section);
        if section.is_some_and(|s| s.new_page_before == Some(true)) && !current.is_empty() { flush(&mut current, &mut used, &mut pages, &mut gap); }
        let pair = if must_pair(b) { heights.get(k + 1).copied().unwrap_or(0.0) } else { 0.0 };
        if used + (h + pair) > usable && !current.is_empty() { flush(&mut current, &mut used, &mut pages, &mut gap); }
        if current.is_empty() && !pages.is_empty() {
            for &(level, hi) in &open {
                if !repeats(&result.bands[hi]) { continue; }
                if b.kind == BandType::GroupHeader && level >= b.group_level.unwrap_or(0) { continue; }
                current.push(hi);
                used += height_of[&hi];
            }
        }
        current.push(bi);
        used += h;
        match b.kind {
            BandType::GroupHeader => { let l = b.group_level.unwrap_or(0); open.retain(|&(x, _)| x < l); open.push((l, bi)); }
            BandType::GroupFooter => { let l = b.group_level.unwrap_or(0); open.retain(|&(x, _)| x < l); }
            _ => {}
        }
        if section.is_some_and(|s| s.print_at_bottom == Some(true)) { gap = (usable - used).max(0.0); flush(&mut current, &mut used, &mut pages, &mut gap); continue; }
        if section.is_some_and(|s| s.new_page_after == Some(true)) { flush(&mut current, &mut used, &mut pages, &mut gap); }
    }
    flush(&mut current, &mut used, &mut pages, &mut gap);
    if pages.is_empty() { pages.push(Page { number: 1, bands: vec![], gap: 0.0, page_header: None, page_footer: None }); }

    let total = pages.len();
    for page in pages.iter_mut() {
        let mk = |kind: BandType, sref: SectionRef, def: Option<&crate::schema::Section>| -> Option<Band> {
            let section = def?;
            let ctx = numbering_ctx(result, page.number, total);
            let items = (0..section.items.len()).map(|index| MaterializedItem { index, ctx: ctx.clone(), sub: None }).collect();
            Some(Band { kind, section: sref, group_name: None, group_value: None, group_level: None, row_index: None, items, ctx })
        };
        page.page_header = mk(BandType::PageHeader, SectionRef::PageHeader, header_def);
        page.page_footer = mk(BandType::PageFooter, SectionRef::PageFooter, footer_def);
    }
    Paginated { pages, total_pages: total, heights }
}
