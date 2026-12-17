//! Wires the Cursor-facing API routes.

pub mod bidi;
mod handlers;
pub mod proxy;
mod request_body;
mod run;
mod run_sse;

pub use handlers::router;

#[cfg(test)]
pub(crate) use handlers::router_with_proxy;
