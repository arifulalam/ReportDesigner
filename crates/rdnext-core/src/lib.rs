//! ReportDesigner core (Rust). Behaviour is specified by the TypeScript reference
//! implementation and the vectors in `conformance/`.
pub mod api;
pub mod barcode;
pub mod charts;
pub mod culture;
pub mod data;
pub mod dates;
pub mod draw;
pub mod export_csv;
pub mod escpos_raster;
pub mod export_label;
pub mod export_escpos;
pub mod export_docx;
pub mod export_xlsx;
pub mod expression;
pub mod features;
pub mod fonts;
pub mod image;
pub mod layout;
pub mod numwords;
pub mod paginate;
pub mod params;
pub mod pdf;
pub mod qr;
pub mod render_html;
pub mod render_pdf;
pub mod scene;
pub mod schema;
pub mod svgdraw;
pub mod value;
pub mod zip;

pub use expression::{evaluate, interpolate, EvalContext, EvalError};
pub use value::Value;
