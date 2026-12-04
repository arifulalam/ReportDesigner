//! Report → Word (.docx). Every page of the paginated report becomes one Word page; text, lines and boxes are placed as
//! anchored shapes at their exact positions, so the Word document looks like the PDF and every text stays editable.
use crate::layout::LayoutResult;
use crate::scene::{build, SImage, ScenePage};
use crate::zip::{xml_escape, ZipWriter};

const EMU: f64 = 12_700.0; // per point
fn emu(pt: f64) -> i64 { (pt * EMU).round() as i64 }
fn twips(pt: f64) -> i64 { (pt * 20.0).round() as i64 }

fn font_name(f: Option<&str>) -> String {
    let first = f.unwrap_or("").split(',').next().unwrap_or("").trim().trim_matches(['"', '\'']).trim();
    match first.to_lowercase().as_str() { "" | "helvetica" | "sans-serif" | "arial" => "Arial".into(), "times" | "times-roman" | "serif" => "Times New Roman".into(), "courier" | "monospace" => "Courier New".into(), _ => first.to_string() }
}

struct Ids { id: u32, z: u32, media: Vec<(String, bool, std::sync::Arc<Vec<u8>>)>, links: Vec<String> }

impl Ids {
    /// relationship index (1-based) of an embedded picture, de-duplicated by source
    fn media_index(&mut self, im: &SImage) -> usize {
        match self.media.iter().position(|(k, ..)| *k == im.key) {
            Some(i) => i + 1,
            None => { self.media.push((im.key.clone(), im.png, im.data.clone())); self.media.len() }
        }
    }
}

fn picture(ids: &mut Ids, im: &SImage) -> String {
    ids.id += 1; ids.z += 1;
    let rid = ids.media_index(im);
    let (cx, cy) = (emu(im.w.max(0.0)), emu(im.h.max(0.0)));
    let pm = |v: f64| (v * 100_000.0).round() as i64;
    let crop = if im.crop.iter().any(|c| *c > 0.0) { format!("<a:srcRect l=\"{}\" t=\"{}\" r=\"{}\" b=\"{}\"/>", pm(im.crop[0]), pm(im.crop[1]), pm(im.crop[2]), pm(im.crop[3])) } else { String::new() };
    format!(
        "<w:r><w:drawing><wp:anchor distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\" simplePos=\"0\" relativeHeight=\"{z}\" behindDoc=\"0\" locked=\"0\" layoutInCell=\"1\" allowOverlap=\"1\">\
<wp:simplePos x=\"0\" y=\"0\"/><wp:positionH relativeFrom=\"page\"><wp:posOffset>{px}</wp:posOffset></wp:positionH><wp:positionV relativeFrom=\"page\"><wp:posOffset>{py}</wp:posOffset></wp:positionV>\
<wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:effectExtent l=\"0\" t=\"0\" r=\"0\" b=\"0\"/><wp:wrapNone/><wp:docPr id=\"{id}\" name=\"Picture {id}\"/><wp:cNvGraphicFramePr/>\
<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:nvPicPr><pic:cNvPr id=\"{id}\" name=\"Picture {id}\"/><pic:cNvPicPr/></pic:nvPicPr>\
<pic:blipFill><a:blip r:embed=\"rId{rid}\"/>{crop}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>\
<pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>",
        z = ids.z, px = emu(im.x), py = emu(im.y), id = ids.id)
}

#[allow(clippy::too_many_arguments)]
fn anchor(ids: &mut Ids, x: f64, y: f64, w: f64, h: f64, flip_v: bool, rot: f64, geom: &str, fill: &str, line: &str, text: Option<&str>) -> String {
    ids.id += 1; ids.z += 1;
    let (cx, cy) = (emu(w.max(0.0)), emu(h.max(0.0)));
    let flip = format!("{}{}", if rot != 0.0 { format!(" rot=\"{}\"", (rot * 60000.0).round() as i64) } else { String::new() }, if flip_v { " flipV=\"1\"" } else { "" });
    let geom = if geom.starts_with('<') { geom.to_string() } else { format!("<a:prstGeom prst=\"{geom}\"><a:avLst/></a:prstGeom>") };
    let txbx = text.map(|t| format!("<wps:txbx><w:txbxContent>{t}</w:txbxContent></wps:txbx>")).unwrap_or_default();
    let tx_attr = if text.is_some() { " txBox=\"1\"" } else { "" };
    format!(
        "<w:r><w:drawing><wp:anchor distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\" simplePos=\"0\" relativeHeight=\"{z}\" behindDoc=\"0\" locked=\"0\" layoutInCell=\"1\" allowOverlap=\"1\">\
<wp:simplePos x=\"0\" y=\"0\"/><wp:positionH relativeFrom=\"page\"><wp:posOffset>{px}</wp:posOffset></wp:positionH><wp:positionV relativeFrom=\"page\"><wp:posOffset>{py}</wp:posOffset></wp:positionV>\
<wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:effectExtent l=\"0\" t=\"0\" r=\"0\" b=\"0\"/><wp:wrapNone/><wp:docPr id=\"{id}\" name=\"Shape {id}\"/><wp:cNvGraphicFramePr/>\
<a:graphic><a:graphicData uri=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\"><wps:wsp><wps:cNvSpPr{tx_attr}/>\
<wps:spPr><a:xfrm{flip}><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm>{geom}{fill}{line}</wps:spPr>{txbx}\
<wps:bodyPr rot=\"0\" vert=\"horz\" wrap=\"square\" lIns=\"0\" tIns=\"0\" rIns=\"0\" bIns=\"0\" anchor=\"t\"><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>",
        z = ids.z, px = emu(x), py = emu(y), id = ids.id)
}

fn solid(c: &str) -> String { format!("<a:solidFill><a:srgbClr val=\"{c}\"/></a:solidFill>") }
fn stroke(c: Option<&str>, w: f64) -> String {
    match c { Some(c) => format!("<a:ln w=\"{}\">{}</a:ln>", emu(w.max(0.25)), solid(c)), None => "<a:ln><a:noFill/></a:ln>".into() }
}

fn paragraph(page: &ScenePage, ids: &mut Ids, first: bool) -> String {
    let mut p = String::from("<w:p><w:pPr>");
    if !first { p.push_str("<w:pageBreakBefore/>"); }
    p.push_str("<w:spacing w:before=\"0\" w:after=\"0\" w:line=\"20\" w:lineRule=\"exact\"/></w:pPr>");
    for r in &page.rects {
        let fill = r.fill.as_deref().map(solid).unwrap_or_else(|| "<a:noFill/>".into());
        p.push_str(&anchor(ids, r.x, r.y, r.w, r.h, false, 0.0, "rect", &fill, &stroke(r.stroke.as_deref(), r.stroke_w), None));
    }
    for l in &page.lines {
        let (x, y) = (l.x1.min(l.x2), l.y1.min(l.y2));
        let flip = (l.x2 - l.x1) * (l.y2 - l.y1) < 0.0;
        p.push_str(&anchor(ids, x, y, (l.x2 - l.x1).abs(), (l.y2 - l.y1).abs(), flip, 0.0, "line", "<a:noFill/>", &stroke(Some(&l.color), l.w), None));
    }
    for im in &page.images { p.push_str(&picture(ids, im)); }
    for pl in &page.polys {
        let (minx, maxx) = pl.pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), p| (a.min(p.0), b.max(p.0)));
        let (miny, maxy) = pl.pts.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), p| (a.min(p.1), b.max(p.1)));
        let (w, h) = (emu(maxx - minx).max(1), emu(maxy - miny).max(1));
        let mut path = String::new();
        for (i, (px, py)) in pl.pts.iter().enumerate() {
            let pt = format!("<a:pt x=\"{}\" y=\"{}\"/>", emu(px - minx), emu(py - miny));
            path.push_str(&if i == 0 { format!("<a:moveTo>{pt}</a:moveTo>") } else { format!("<a:lnTo>{pt}</a:lnTo>") });
        }
        if pl.closed { path.push_str("<a:close/>"); }
        let geom = format!("<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l=\"0\" t=\"0\" r=\"r\" b=\"b\"/><a:pathLst><a:path w=\"{w}\" h=\"{h}\">{path}</a:path></a:pathLst></a:custGeom>");
        let fill = pl.fill.as_deref().map(solid).unwrap_or_else(|| "<a:noFill/>".into());
        p.push_str(&anchor(ids, minx, miny, maxx - minx, maxy - miny, false, 0.0, &geom, &fill, &stroke(pl.stroke.as_deref(), pl.stroke_w), None));
    }
    for t in page.texts.iter().filter(|t| t.vis != crate::scene::Vis::SheetOnly) {
        if t.text.is_empty() && t.fill.is_none() && !t.bordered { continue; }
        let jc = match t.align { 'r' => "right", 'c' => "center", _ => "left" };
        let mut rpr = format!("<w:rFonts w:ascii=\"{0}\" w:hAnsi=\"{0}\" w:cs=\"{0}\"/>", xml_escape(&font_name(t.family.as_deref())));
        if t.bold { rpr.push_str("<w:b/><w:bCs/>"); }
        if t.italic { rpr.push_str("<w:i/><w:iCs/>"); }
        if let Some(c) = &t.color { rpr.push_str(&format!("<w:color w:val=\"{c}\"/>")); }
        let half = (t.size * 2.0).round() as i64;
        rpr.push_str(&format!("<w:sz w:val=\"{half}\"/><w:szCs w:val=\"{half}\"/>"));
        if t.underline { rpr.push_str("<w:u w:val=\"single\"/>"); }
        let mut runs = String::new();
        for (i, line) in xml_escape(&t.text).split('\n').enumerate() {
            if i > 0 { runs.push_str(&format!("<w:r><w:rPr>{rpr}</w:rPr><w:br/></w:r>")); }
            runs.push_str(&format!("<w:r><w:rPr>{rpr}</w:rPr><w:t xml:space=\"preserve\">{}</w:t></w:r>", line.trim_end_matches('\r')));
        }
        // external links become Word hyperlinks; a `#bookmark` link has no target in the Word export
        if !t.link.is_empty() && !t.link.starts_with('#') {
            ids.links.push(t.link.clone());
            runs = format!("<w:hyperlink r:id=\"rIdL{}\">{runs}</w:hyperlink>", ids.links.len());
        }
        let para = format!("<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"0\" w:line=\"{}\" w:lineRule=\"exact\"/><w:jc w:val=\"{jc}\"/></w:pPr>{runs}</w:p>", twips(t.size * 1.35));
        let fill = t.fill.as_deref().map(solid).unwrap_or_else(|| "<a:noFill/>".into());
        // non-wrapping fields get generous height so a long value never spills into a second visual line
        p.push_str(&anchor(ids, t.x, t.y, t.w, t.h.max(t.size * 1.35), false, t.rot, "rect", &fill, "<a:ln><a:noFill/></a:ln>", Some(&para)));
    }
    p.push_str("</w:p>");
    p
}

pub fn render_docx(result: &LayoutResult) -> Result<Vec<u8>, String> {
    let scene = build(result).map_err(|e| e.0)?;
    let mut ids = Ids { id: 0, z: 0, media: Vec::new(), links: Vec::new() };
    let mut body = String::new();
    for (i, page) in scene.pages.iter().enumerate() { body.push_str(&paragraph(page, &mut ids, i == 0)); }
    if scene.pages.is_empty() { body.push_str("<w:p/>"); }
    let landscape = scene.width > scene.height;
    // standard paper sizes get Word's exact values so the document reports "A4" rather than "209.6 x 296.6 mm"
    let (short, long) = (scene.width.min(scene.height), scene.width.max(scene.height));
    let (pw, ph) = [(595.0, 842.0, 11906, 16838), (612.0, 792.0, 12240, 15840), (612.0, 1008.0, 12240, 20160), (420.0, 595.0, 8391, 11906)]
        .iter().find(|(a, b, _, _)| (short - a).abs() < 1.5 && (long - b).abs() < 1.5).map_or((twips(short), twips(long)), |&(_, _, w, h)| (w, h));
    let (w, h) = if landscape { (ph, pw) } else { (pw, ph) };
    let doc = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:wps=\"http://schemas.microsoft.com/office/word/2010/wordprocessingShape\"><w:body>{body}<w:sectPr><w:pgSz w:w=\"{w}\" w:h=\"{h}\"{orient}/><w:pgMar w:top=\"0\" w:right=\"0\" w:bottom=\"0\" w:left=\"0\" w:header=\"0\" w:footer=\"0\" w:gutter=\"0\"/></w:sectPr></w:body></w:document>",
        orient = if landscape { " w:orient=\"landscape\"" } else { "" });
    let mut z = ZipWriter::new();
    z.add("[Content_Types].xml", b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Default Extension=\"jpeg\" ContentType=\"image/jpeg\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/></Types>");
    z.add("_rels/.rels", b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/></Relationships>");
    z.add("docProps/core.xml", format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>{}</dc:title></cp:coreProperties>", xml_escape(&scene.title)).as_bytes());
    z.add("word/document.xml", doc.as_bytes());
    if !ids.media.is_empty() || !ids.links.is_empty() {
        let mut rels = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">");
        for (i, (_, png, data)) in ids.media.iter().enumerate() {
            let name = format!("image{}.{}", i + 1, if *png { "png" } else { "jpeg" });
            rels.push_str(&format!("<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/{name}\"/>", i + 1));
            z.add(&format!("word/media/{name}"), data.as_slice());
        }
        for (i, l) in ids.links.iter().enumerate() {
            rels.push_str(&format!("<Relationship Id=\"rIdL{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"{}\" TargetMode=\"External\"/>", i + 1, xml_escape(l)));
        }
        rels.push_str("</Relationships>");
        z.add("word/_rels/document.xml.rels", rels.as_bytes());
    }
    Ok(z.finish())
}
