//! WebAssembly bindings. All logic lives in `rdnext_core::api`; this file only adapts types.
use rdnext_core::api::{self, Output};
use rdnext_core::fonts::FontRegistry;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Engine { fonts: Arc<FontRegistry> }

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Engine {
        // no wall clock in WASM: seed NewId() from the host's RNG
        rdnext_core::expression::set_entropy((js_sys::Math::random() * 9007199254740992.0) as u64);
        Engine { fonts: Arc::new(FontRegistry::new()) }
    }

    /// Register a TrueType/OpenType font (bytes). `family` overrides the name inside the font.
    #[wasm_bindgen(js_name = addFont)]
    pub fn add_font(&mut self, bytes: &[u8], family: Option<String>) -> Result<(), JsError> {
        // Arc::make_mut-style: registry is only shared during a render call, so this never clones in practice
        let reg = Arc::get_mut(&mut self.fonts).ok_or_else(|| JsError::new("fonts are busy"))?;
        reg.add(bytes.to_vec(), family.as_deref(), None, None).map(|_| ()).map_err(|e| JsError::new(&e))
    }

    /// Render a request document (see rdnext_core::api) to an HTML string.
    #[wasm_bindgen(js_name = renderHtml)]
    pub fn render_html(&self, request: &str) -> Result<String, JsError> {
        let req = with_format(request, "html")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Html(h)) => Ok(h), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to PDF bytes.
    #[wasm_bindgen(js_name = renderPdf)]
    pub fn render_pdf(&self, request: &str) -> Result<Vec<u8>, JsError> {
        let req = with_format(request, "pdf")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Pdf(p)) => Ok(p), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to an Excel workbook (.xlsx bytes).
    #[wasm_bindgen(js_name = renderXlsx)]
    pub fn render_xlsx(&self, request: &str) -> Result<Vec<u8>, JsError> {
        let req = with_format(request, "xlsx")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Xlsx(p)) => Ok(p), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to a Word document (.docx bytes).
    #[wasm_bindgen(js_name = renderDocx)]
    pub fn render_docx(&self, request: &str) -> Result<Vec<u8>, JsError> {
        let req = with_format(request, "docx")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Docx(p)) => Ok(p), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to ESC/POS bytes for a thermal receipt printer.
    #[wasm_bindgen(js_name = renderEscpos)]
    pub fn render_escpos(&self, request: &str) -> Result<Vec<u8>, JsError> {
        let req = with_format(request, "escpos")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Escpos(b)) => Ok(b), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to Zebra ZPL II bytes for a label printer.
    #[wasm_bindgen(js_name = renderZpl)]
    pub fn render_zpl(&self, request: &str) -> Result<Vec<u8>, JsError> {
        let req = with_format(request, "zpl")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Zpl(b)) => Ok(b), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to Eltron/Zebra EPL2 bytes for a label printer.
    #[wasm_bindgen(js_name = renderEpl)]
    pub fn render_epl(&self, request: &str) -> Result<Vec<u8>, JsError> {
        let req = with_format(request, "epl")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Epl(b)) => Ok(b), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// The value list of a query-backed or cascading parameter as JSON text; the request names it in `parameter`.
    #[wasm_bindgen(js_name = parameterOptions)]
    pub fn parameter_options(&self, request: &str) -> Result<String, JsError> {
        let req = with_format(request, "options")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Json(s)) => Ok(s), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }

    /// Render a request document to CSV text (UTF-8 with a byte-order mark).
    #[wasm_bindgen(js_name = renderCsv)]
    pub fn render_csv(&self, request: &str) -> Result<String, JsError> {
        let req = with_format(request, "csv")?;
        match api::render(&req, self.fonts.clone()) { Ok(Output::Csv(s)) => Ok(s), Ok(_) => Err(JsError::new("unexpected output")), Err(e) => Err(JsError::new(&e)) }
    }
}

impl Default for Engine { fn default() -> Self { Self::new() } }

/// `{"used":[...],"unlicensed":[{"feature","tier"}]}` for a report definition.
#[wasm_bindgen(js_name = featuresUsed)]
pub fn features_used(report: &str, tier: Option<String>) -> Result<String, JsError> {
    api::features_used(report, tier.as_deref()).map_err(|e| JsError::new(&e))
}

fn with_format(request: &str, format: &str) -> Result<String, JsError> {
    let mut v: serde_json::Value = serde_json::from_str(request).map_err(|e| JsError::new(&format!("bad request: {e}")))?;
    v["format"] = serde_json::Value::String(format.into());
    Ok(v.to_string())
}
