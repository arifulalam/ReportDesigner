//! C ABI over `rdnext_core::api`. See include/rdnext.h for the contract.
#![allow(clippy::missing_safety_doc)]
use rdnext_core::api::{self, Output};
use rdnext_core::fonts::FontRegistry;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

const OK: c_int = 0;
const ERR: c_int = 1;
const PANIC: c_int = 2;
const BAD_ARG: c_int = 3;

#[repr(C)]
pub struct RdBuffer { data: *mut u8, len: usize }
pub struct RdEngine { fonts: Arc<FontRegistry> }
pub struct RdSink { buf: Vec<u8> }
pub type RdDataCallback = Option<unsafe extern "C" fn(user: *mut c_void, datasource_json: *const c_char, params_json: *const c_char, sink: *mut RdSink) -> c_int>;

unsafe fn put(out: *mut RdBuffer, bytes: Vec<u8>) {
    if out.is_null() { return; }
    let b = bytes.into_boxed_slice();
    let len = b.len();
    (*out).data = Box::into_raw(b) as *mut u8;
    (*out).len = len;
}

unsafe fn cstr<'a>(p: *const c_char) -> Option<&'a str> { if p.is_null() { None } else { CStr::from_ptr(p).to_str().ok() } }

/// run `f`, turning Err(msg) and panics into return codes with the message in `out`
unsafe fn guard(out: *mut RdBuffer, f: impl FnOnce() -> Result<Vec<u8>, (c_int, String)>) -> c_int {
    if !out.is_null() { (*out).data = std::ptr::null_mut(); (*out).len = 0; }
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(bytes)) => { put(out, bytes); OK }
        Ok(Err((code, msg))) => { put(out, msg.into_bytes()); code }
        Err(p) => {
            let m = p.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "internal error".into());
            put(out, format!("internal error: {m}").into_bytes());
            PANIC
        }
    }
}

#[no_mangle] pub extern "C" fn rd_abi_version() -> u32 { 1 }
#[no_mangle] pub extern "C" fn rd_version() -> *const c_char { concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr() as *const c_char }

#[no_mangle] pub extern "C" fn rd_engine_new() -> *mut RdEngine {
    // no wall clock guarantees across hosts for ids: mix in an address-space dependent value
    let b = Box::new(RdEngine { fonts: Arc::new(FontRegistry::new()) });
    rdnext_core::expression::set_entropy(&*b as *const RdEngine as usize as u64);
    Box::into_raw(b)
}
#[no_mangle] pub unsafe extern "C" fn rd_engine_free(e: *mut RdEngine) { if !e.is_null() { drop(Box::from_raw(e)); } }

#[no_mangle] pub unsafe extern "C" fn rd_add_font(e: *mut RdEngine, data: *const u8, len: usize, family: *const c_char, out: *mut RdBuffer) -> c_int {
    guard(out, || {
        let e = e.as_mut().ok_or((BAD_ARG, "engine is null".to_string()))?;
        if data.is_null() { return Err((BAD_ARG, "font data is null".into())); }
        let bytes = std::slice::from_raw_parts(data, len).to_vec();
        let reg = Arc::get_mut(&mut e.fonts).ok_or((ERR, "fonts are in use by a running render".to_string()))?;
        reg.add(bytes, cstr(family), None, None).map(|_| vec![]).map_err(|m| (ERR, m))
    })
}

#[no_mangle] pub unsafe extern "C" fn rd_render(e: *mut RdEngine, request: *const c_char, format: c_int, cb: RdDataCallback, user: *mut c_void, out: *mut RdBuffer) -> c_int {
    guard(out, || {
        let e = e.as_ref().ok_or((BAD_ARG, "engine is null".to_string()))?;
        let req = cstr(request).ok_or((BAD_ARG, "request is null or not UTF-8".to_string()))?;
        let mut v: serde_json::Value = serde_json::from_str(req).map_err(|er| (ERR, format!("bad request: {er}")))?;
        v["format"] = serde_json::Value::String(match format { 0 => "html", 1 => "pdf", 2 => "xlsx", 3 => "docx", 4 => "csv", 5 => "escpos", 6 => "options", 7 => "zpl", 8 => "epl", _ => return Err((BAD_ARG, format!("unknown format {format}"))) }.into());
        let req = v.to_string();
        let host = |ds: &rdnext_core::schema::DataSourceDef, params: &indexmap::IndexMap<String, rdnext_core::Value>| -> Result<Vec<serde_json::Value>, String> {
            let cb = cb.ok_or_else(|| format!("data source '{}' needs a host data callback", ds.name))?;
            let dsj = std::ffi::CString::new(serde_json::to_string(ds).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            let pj = std::ffi::CString::new(serde_json::to_string(&params.iter().map(|(k, v)| (k.clone(), api::value_to_json(v))).collect::<serde_json::Map<_, _>>()).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            let mut sink = RdSink { buf: vec![] };
            let rc = cb(user, dsj.as_ptr(), pj.as_ptr(), &mut sink);
            if rc != 0 { return Err(format!("data source '{}': {}", ds.name, String::from_utf8_lossy(&sink.buf))); }
            serde_json::from_slice::<Vec<serde_json::Value>>(&sink.buf).map_err(|er| format!("data source '{}' returned invalid rows JSON: {er}", ds.name))
        };
        let host_opt: Option<api::HostData> = if cb.is_some() { Some(&host) } else { None };
        match api::render_with(&req, e.fonts.clone(), host_opt) {
            Ok(Output::Html(h) | Output::Csv(h) | Output::Json(h)) => Ok(h.into_bytes()),
            Ok(Output::Pdf(b) | Output::Xlsx(b) | Output::Docx(b) | Output::Escpos(b) | Output::Zpl(b) | Output::Epl(b)) => Ok(b),
            Err(m) => Err((ERR, m)),
        }
    })
}

#[no_mangle] pub unsafe extern "C" fn rd_features_used(report: *const c_char, tier: *const c_char, out: *mut RdBuffer) -> c_int {
    guard(out, || {
        let r = cstr(report).ok_or((BAD_ARG, "report is null or not UTF-8".to_string()))?;
        api::features_used(r, cstr(tier)).map(String::into_bytes).map_err(|m| (ERR, m))
    })
}

#[no_mangle] pub unsafe extern "C" fn rd_sink_write(sink: *mut RdSink, data: *const u8, len: usize) {
    if let (Some(s), false) = (sink.as_mut(), data.is_null()) { s.buf.extend_from_slice(std::slice::from_raw_parts(data, len)); }
}

#[no_mangle] pub unsafe extern "C" fn rd_buffer_free(b: *mut RdBuffer) {
    if b.is_null() || (*b).data.is_null() { return; }
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut((*b).data, (*b).len)));
    (*b).data = std::ptr::null_mut(); (*b).len = 0;
}
