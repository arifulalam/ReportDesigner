//! cargo run -p reportdesigner --example invoice -- ../../sdk/fixtures/invoice-request.json out.pdf [font.ttf ...]
use reportdesigner::{Engine, Request};

fn main() -> Result<(), reportdesigner::Error> {
    let mut args = std::env::args().skip(1);
    let (Some(input), Some(output)) = (args.next(), args.next()) else {
        eprintln!("usage: invoice <request.json> <out.pdf|.html|.xlsx|.docx> [font.ttf ...]");
        std::process::exit(2);
    };
    let mut engine = Engine::new();
    for font in args { engine.add_font(std::fs::read(font).expect("font"), None, None, None)?; }
    let request = Request::from_json(&std::fs::read_to_string(input).expect("request"))?;
    let bytes = match output.rsplit('.').next() {
        Some("html") => engine.render_html(&request)?.into_bytes(),
        Some("xlsx") => engine.render_xlsx(&request)?,
        Some("docx") => engine.render_docx(&request)?,
        _ => engine.render_pdf(&request)?,
    };
    std::fs::write(&output, bytes).expect("write");
    println!("wrote {output}");
    Ok(())
}
