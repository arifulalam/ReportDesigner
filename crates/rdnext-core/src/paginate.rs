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

/// An underlay band takes no room in the flow: it is drawn behind the band that follows it, from the same top edge.
pub fn is_underlay(result: &LayoutResult, band: &Band) -> bool {
    result.section(band.section).is_some_and(|s| s.underlay_following == Some(true))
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
    /// column mode only: for each unit of `bands`, the number of bands stacked in each of its columns (empty = one band per unit)
    pub units: Vec<Vec<usize>>,
    /// page number shown by PageNum()/TotalPages() in headers and footers (restarts after a resetPageNumber group)
    pub page_num: usize,
    pub page_total: usize,
    /// a resetPageNumber group header starts this page
    pub resets: bool,
    pub page_header: Option<Band>,
    pub page_footer: Option<Band>,
}

pub struct ColumnSpec { pub count: usize, pub gap: f64, pub width: f64, pub down: bool }

/// Column geometry for a report: `count` 1 means a plain single-column flow.
pub fn column_spec(def: &crate::schema::ReportDef, content_width: f64) -> ColumnSpec {
    let c = def.page_setup.as_ref().and_then(|p| p.columns.as_ref());
    let count = c.map_or(1, |c| c.count.max(1) as usize);
    let gap = if count > 1 { c.and_then(|c| c.gap).unwrap_or(0.0).max(0.0) } else { 0.0 };
    let down = count > 1 && c.and_then(|c| c.direction.as_deref()) == Some("down");
    ColumnSpec { count, gap, width: (content_width - gap * (count as f64 - 1.0)) / count as f64, down }
}

/// A page's bands split into units (rows), each a list of columns, each a vertical stack of band indices.
/// Without column mode every band is its own unit.
pub fn page_units(page: &Page) -> Vec<Vec<Vec<usize>>> {
    if page.units.is_empty() { return page.bands.iter().map(|&b| vec![vec![b]]).collect(); }
    let mut out = vec![];
    let mut i = 0;
    for u in &page.units {
        let mut cols = vec![];
        for &n in u { cols.push(page.bands[i..i + n].to_vec()); i += n; }
        out.push(cols);
    }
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
    let sec = &result.def.sections;
    // variants: the first physical page and even pages may carry their own header/footer (first wins; a missing variant falls back to the plain one)
    let header_at = |n: usize| -> Option<(SectionRef, &crate::schema::Section)> {
        if n == 1 { if let Some(s) = &sec.first_page_header { return Some((SectionRef::FirstPageHeader, s)); } }
        if n.is_multiple_of(2) { if let Some(s) = &sec.even_page_header { return Some((SectionRef::EvenPageHeader, s)); } }
        sec.page_header.as_ref().map(|s| (SectionRef::PageHeader, s))
    };
    let footer_at = |n: usize| -> Option<(SectionRef, &crate::schema::Section)> {
        if n == 1 { if let Some(s) = &sec.first_page_footer { return Some((SectionRef::FirstPageFooter, s)); } }
        if n.is_multiple_of(2) { if let Some(s) = &sec.even_page_footer { return Some((SectionRef::EvenPageFooter, s)); } }
        sec.page_footer.as_ref().map(|s| (SectionRef::PageFooter, s))
    };
    let reserved = |s: Option<(SectionRef, &crate::schema::Section)>| s.map(|(_, s)| s).filter(|s| s.underlay_following != Some(true)).and_then(|s| s.height).unwrap_or(0.0);
    // room for content on the page being filled (its number is the count of finished pages + 1)
    let usable_at = |n: usize| m.content_height - reserved(header_at(n)) - reserved(footer_at(n));

    let content: Vec<usize> = result.bands.iter().enumerate().filter(|(_, b)| !matches!(b.kind, BandType::PageHeader | BandType::PageFooter)).map(|(i, _)| i).collect();
    let heights: Vec<f64> = content.iter().map(|&i| if is_underlay(result, &result.bands[i]) { 0.0 } else { estimate_band_height(result, &result.bands[i]) }).collect();

    let must_pair = |b: &Band| -> bool {
        if is_underlay(result, b) { return true; }
        if b.kind != BandType::GroupHeader { return false; }
        if result.section(b.section).is_some_and(|s| s.keep_together == Some(true)) { return true; }
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == b.group_name).and_then(|g| g.keep_together).unwrap_or(false)
    };

    let cols = column_spec(&result.def, m.content_width);
    let column_mode = cols.count > 1;
    // column mode: consecutive details bands are packed into rows of up to `count` (across), or into one run that is
    // filled column by column (down); a row is as tall as its tallest column
    struct Unit { bands: Vec<usize>, run: bool }   // positions in `content`
    let mut units: Vec<Unit> = vec![];
    for (k, &bi) in content.iter().enumerate() {
        let b = &result.bands[bi];
        let is_det = column_mode && b.kind == BandType::Details && !is_underlay(result, b);
        let joins = is_det && !result.section(b.section).is_some_and(|s| s.new_page_before == Some(true))
            && units.last().is_some_and(|u| result.bands[content[u.bands[0]]].kind == BandType::Details);
        if joins && (cols.down || units.last().is_some_and(|u| u.bands.len() < cols.count)) { units.last_mut().unwrap().bands.push(k); }
        else { units.push(Unit { bands: vec![k], run: is_det && cols.down }); }
    }
    let unit_h: Vec<f64> = units.iter().map(|u| u.bands.iter().map(|&k| heights[k]).fold(0.0, f64::max)).collect();

    struct Flow { pages: Vec<Page>, current: Vec<usize>, out: Vec<Vec<usize>>, resets: bool, used: f64, placed: usize, gap: f64, column_mode: bool }
    impl Flow {
        fn flush(&mut self) {
            if !self.current.is_empty() {
                let n = self.pages.len() + 1;
                let units = std::mem::take(&mut self.out);
                self.pages.push(Page { number: n, bands: std::mem::take(&mut self.current), gap: self.gap, units: if self.column_mode { units } else { vec![] }, page_num: 0, page_total: 0, resets: std::mem::take(&mut self.resets), page_header: None, page_footer: None });
                self.used = 0.0; self.placed = 0;
            } else { self.out.clear(); }
            self.gap = 0.0;
        }
        fn place(&mut self, columns: &[Vec<usize>], h: f64) {
            for c in columns { self.current.extend(c.iter().copied()); }
            self.out.push(columns.iter().map(|c| c.len()).collect());
            self.used += h;
            self.placed += 1;
        }
    }
    let mut f = Flow { pages: vec![], current: vec![], out: vec![], resets: false, used: 0.0, placed: 0, gap: 0.0, column_mode };
    // groups whose header is open (printed, footer not yet reached); those flagged repeatHeader are printed again on every new page
    let mut open: Vec<(usize, usize)> = vec![];   // (group level, band index of its header)
    let height_of: std::collections::HashMap<usize, f64> = content.iter().copied().zip(heights.iter().copied()).collect();
    let resets_numbering = |hb: &Band| -> bool {
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == hb.group_name).and_then(|g| g.reset_page_number).unwrap_or(false)
    };
    let repeats = |hb: &Band| -> bool {
        result.def.groups.iter().flatten().find(|g| Some(g.name.clone().unwrap_or_else(|| g.field.clone())) == hb.group_name).and_then(|g| g.repeat_header).unwrap_or(false)
    };
    // a new page: repeat the headers of the groups we are still inside (outer groups only when b opens a new inner group)
    let fill_repeats = |f: &mut Flow, open: &Vec<(usize, usize)>, b: &Band| {
        for &(level, hi) in open {
            if !repeats(&result.bands[hi]) { continue; }
            if b.kind == BandType::GroupHeader && level >= b.group_level.unwrap_or(0) { continue; }
            f.current.push(hi);
            f.out.push(vec![1]);
            f.used += height_of[&hi];
        }
    };
    for (ui, unit) in units.iter().enumerate() {
        let bi = content[unit.bands[0]];
        let b = &result.bands[bi];
        let h = unit_h[ui];
        let section = result.section(b.section);
        let resets_here = b.kind == BandType::GroupHeader && resets_numbering(b);
        if (section.is_some_and(|s| s.new_page_before == Some(true)) || resets_here) && !f.current.is_empty() { f.flush(); }

        if unit.run {
            // newspaper columns: fill each column to the page's remaining height, then the next column; a full page starts the next one
            let mut idx = 0;
            while idx < unit.bands.len() {
                if f.current.is_empty() && !f.pages.is_empty() { fill_repeats(&mut f, &open, &result.bands[content[unit.bands[idx]]]); }
                let avail = usable_at(f.pages.len() + 1) - f.used;
                if f.placed > 0 && heights[unit.bands[idx]] > avail { f.flush(); continue; }
                let mut block: Vec<Vec<usize>> = vec![];
                let mut block_h = 0.0_f64;
                let mut c = 0;
                while c < cols.count && idx < unit.bands.len() {
                    let mut col: Vec<usize> = vec![];
                    let mut col_h = 0.0;
                    while idx < unit.bands.len() {
                        let bh = heights[unit.bands[idx]];
                        if col_h + bh > avail && !(col.is_empty() && block.is_empty()) { break; }
                        col.push(content[unit.bands[idx]]); idx += 1; col_h += bh;
                    }
                    if col.is_empty() { break; }
                    block.push(col); block_h = block_h.max(col_h);
                    c += 1;
                }
                f.place(&block, block_h);
                if idx < unit.bands.len() { f.flush(); }
            }
            continue;
        }

        let pair = if must_pair(b) { unit_h.get(ui + 1).copied().unwrap_or(0.0) } else { 0.0 };
        if f.used + (h + pair) > usable_at(f.pages.len() + 1) && !f.current.is_empty() { f.flush(); }
        if f.current.is_empty() && !f.pages.is_empty() { fill_repeats(&mut f, &open, b); }
        if resets_here { f.resets = true; }
        let columns: Vec<Vec<usize>> = unit.bands.iter().map(|&k| vec![content[k]]).collect();
        f.place(&columns, h);
        match b.kind {
            BandType::GroupHeader => { let l = b.group_level.unwrap_or(0); open.retain(|&(x, _)| x < l); open.push((l, bi)); }
            BandType::GroupFooter => { let l = b.group_level.unwrap_or(0); open.retain(|&(x, _)| x < l); }
            _ => {}
        }
        if section.is_some_and(|s| s.print_at_bottom == Some(true)) { f.gap = (usable_at(f.pages.len() + 1) - f.used).max(0.0); f.flush(); continue; }
        if section.is_some_and(|s| s.new_page_after == Some(true)) { f.flush(); }
    }
    f.flush();
    let mut pages = f.pages;
    if pages.is_empty() { pages.push(Page { number: 1, bands: vec![], gap: 0.0, units: vec![], page_num: 1, page_total: 1, resets: false, page_header: None, page_footer: None }); }

    let total = pages.len();
    let starts: Vec<usize> = (0..pages.len()).filter(|&i| i == 0 || pages[i].resets).collect();
    for (k, &st) in starts.iter().enumerate() {
        let end = starts.get(k + 1).copied().unwrap_or(pages.len());
        for (k2, page) in pages[st..end].iter_mut().enumerate() { page.page_num = k2 + 1; page.page_total = end - st; }
    }
    for page in pages.iter_mut() {
        let mk = |kind: BandType, def: Option<(SectionRef, &crate::schema::Section)>| -> Option<Band> {
            let (sref, section) = def?;
            let ctx = numbering_ctx(result, page.page_num, page.page_total);
            let items = (0..section.items.len()).map(|index| MaterializedItem { index, ctx: ctx.clone(), sub: None }).collect();
            Some(Band { kind, section: sref, group_name: None, group_value: None, group_level: None, row_index: None, items, ctx })
        };
        page.page_header = mk(BandType::PageHeader, header_at(page.number));
        page.page_footer = mk(BandType::PageFooter, footer_at(page.number));
    }
    Paginated { pages, total_pages: total, heights }
}
