// cargo run -p rdnext-core --example export -- <request.json> <out-prefix>   writes <prefix>.xlsx and <prefix>.docx
use rdnext_core::api::{render, Output};
use rdnext_core::fonts::FontRegistry;
use std::sync::Arc;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let req: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    for fmt in ["xlsx", "docx"] {
        let mut r = req.clone(); r["format"] = fmt.into();
        match render(&r.to_string(), Arc::new(FontRegistry::new())).unwrap() { Output::Xlsx(b) | Output::Docx(b) => std::fs::write(format!("{}.{fmt}", a[2]), b).unwrap(), _ => panic!() }
    }
}
