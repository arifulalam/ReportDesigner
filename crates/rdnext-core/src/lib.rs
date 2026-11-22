//! ReportDesigner core (Rust). Behaviour is specified by the TypeScript reference
//! implementation and the vectors in `conformance/`.
pub mod data;
pub mod dates;
pub mod draw;
pub mod expression;
pub mod features;
pub mod layout;
pub mod paginate;
pub mod schema;
pub mod value;

pub use expression::{evaluate, interpolate, EvalContext, EvalError};
pub use value::Value;
