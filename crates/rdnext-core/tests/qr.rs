use rdnext_core::qr::{qr_matrix, qr_svg};

#[test]
fn sizes_follow_the_payload() {
    assert_eq!(qr_matrix("hello world ab").unwrap().len(), 21);
    assert_eq!(qr_matrix("hello world abc").unwrap().len(), 25);
    assert_eq!(qr_matrix(&"x".repeat(213)).unwrap().len(), 57);
    assert!(qr_matrix(&"x".repeat(214)).is_none());
    assert_eq!(qr_matrix(&"é".repeat(7)).unwrap().len(), 21);
}

#[test]
fn svg_header_matches_the_reference_format() {
    let s = qr_svg("abc", 40.0).unwrap();
    assert!(s.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"40\" viewBox=\"-4 -4 29 29\""));
}
