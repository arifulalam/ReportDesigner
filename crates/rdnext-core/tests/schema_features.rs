use rdnext_core::features::*;
use rdnext_core::schema::ReportDef;
use std::path::PathBuf;

fn sample(name: &str) -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/sample").join(name) }

/// 40.0 and 40 are the same JSON number; compare structurally
fn norm(v: serde_json::Value) -> serde_json::Value {
    use serde_json::Value as J;
    match v {
        J::Number(n) => match n.as_f64() { Some(f) if f.fract() == 0.0 && f.abs() < 9e15 => J::from(f as i64), _ => J::Number(n) },
        J::Array(a) => J::Array(a.into_iter().map(norm).collect()),
        J::Object(o) => J::Object(o.into_iter().map(|(k, v)| (k, norm(v))).collect()),
        o => o,
    }
}

fn load(name: &str) -> ReportDef {
    let s = std::fs::read_to_string(sample(name)).unwrap();
    ReportDef::from_json(&s).unwrap_or_else(|e| panic!("{}: {}", name, e))
}

#[test]
fn sample_reports_parse_and_roundtrip() {
    for f in ["invoice.report.json", "region-customers.subreport.json"] {
        let d = load(f);
        let again: ReportDef = serde_json::from_str(&serde_json::to_string(&d).unwrap()).unwrap();
        assert_eq!(d, again, "{f}");
        // serialising must not lose anything: compare with the original JSON as values
        let orig: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(sample(f)).unwrap()).unwrap();
        assert!(norm(serde_json::to_value(&d).unwrap()) == norm(orig), "{f} round trip differs from the file");
    }
}

#[test]
fn manifest_is_consistent() {
    let m = default_manifest();
    assert!(m.features.len() >= 90);
    assert_eq!(validate_manifest(&m), Vec::<String>::new());
}

#[test]
fn features_used_match_typescript() {
    let d = load("invoice.report.json");
    let resolver = |r: &str| std::fs::read_to_string(sample(r)).ok().and_then(|s| ReportDef::from_json(&s).ok());
    let used = features_used_by(&d, Some(&resolver));
    let expected: Vec<String> = serde_json::from_str::<Vec<String>>(&std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../conformance/features-invoice.json")).unwrap()).unwrap();
    assert_eq!(used, expected);
    assert!(Entitlements::community().assert_licensed(&d, Some(&resolver)).is_ok() || !Entitlements::community().unlicensed(&d, Some(&resolver)).is_empty());
}
