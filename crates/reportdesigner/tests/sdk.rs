//! Same checks as every other SDK: the golden invoice renders byte-identically, a SQL source reaches the host
//! callback with defaulted parameters, and the ready-made SQLite provider works.
use reportdesigner::{bind_named, features_used, Engine, Error, GraphqlProvider, Request, RestProvider, SqliteProvider};
use serde_json::json;
use std::path::PathBuf;

fn fixtures() -> PathBuf { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../sdk/fixtures") }
fn read(name: &str) -> Vec<u8> { std::fs::read(fixtures().join(name)).unwrap() }
fn request(name: &str) -> Request { Request::from_json(&String::from_utf8(read(name)).unwrap()).unwrap() }

#[test]
fn golden_invoice_is_byte_identical() {
    let engine = Engine::new();
    let req = request("invoice-request.json");
    assert_eq!(engine.render_html(&req).unwrap().as_bytes(), read("invoice.golden.html").as_slice());
    assert_eq!(engine.render_pdf(&req).unwrap(), read("invoice.golden.pdf"));
}

#[test]
fn xlsx_and_docx_are_zip_packages() {
    let engine = Engine::new();
    let req = request("invoice-request.json");
    assert_eq!(&engine.render_xlsx(&req).unwrap()[..4], b"PK\x03\x04");
    assert_eq!(&engine.render_docx(&req).unwrap()[..4], b"PK\x03\x04");
}

#[test]
fn data_source_callback_gets_the_defaulted_parameters() {
    let mut engine = Engine::new();
    engine.data_source(|call| {
        assert_eq!((call.name.as_str(), call.kind.as_str(), call.connection.as_deref()), ("q", "sql", Some("main")));
        assert_eq!(call.parameters.get("Region"), Some(&json!("EU")), "the report default is applied");
        Ok(vec![json!({ "Name": "Ada" }), json!({ "Name": "Linus" })])
    });
    let html = engine.render_html(&request("sql-request.json")).unwrap();
    assert!(html.contains("Ada") && html.contains("Linus"));
}

#[test]
fn callback_errors_reach_the_caller() {
    let mut engine = Engine::new();
    engine.data_source(|_| Err(Error("database is down".into())));
    let e = engine.render_html(&request("sql-request.json")).unwrap_err();
    assert!(e.to_string().contains("database is down"), "{e}");
}

/// a seeded SQLite file that is deleted when the guard drops
fn sqlite_file() -> (PathBuf, impl Drop) {
    struct Cleanup(PathBuf);
    impl Drop for Cleanup { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let p = std::env::temp_dir().join(format!("rd-sdk-{}-{}.db", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
    let _ = std::fs::remove_file(&p);
    rusqlite::Connection::open(&p).unwrap()
        .execute_batch("create table t(Name text, r text); insert into t values ('Ada','EU'),('Grace','US'),('Linus','EU');").unwrap();
    (p.clone(), Cleanup(p))
}

#[test]
fn sqlite_provider_binds_report_parameters() {
    let (path, _guard) = sqlite_file();
    let mut engine = Engine::new();
    engine.data_source(SqliteProvider::new().path("main", &path).into_data_source());
    let html = engine.render_html(&request("sql-request.json")).unwrap();
    assert!(html.contains("Ada") && html.contains("Linus") && !html.contains("Grace"), "default Region=EU");
    let us = engine.render_html(&request("sql-request.json").parameter("Region", "US")).unwrap();
    assert!(us.contains("Grace") && !us.contains("Ada"));
}

#[test]
fn sqlite_provider_errors_are_clear() {
    let (path, _g) = sqlite_file();
    let mut engine = Engine::new();
    engine.data_source(SqliteProvider::new().path("other", &path).into_data_source());
    let e = engine.render_html(&request("sql-request.json")).unwrap_err().to_string();
    assert!(e.contains("\"main\" is not registered") && e.contains("other"), "{e}");
}

/// a tiny loopback JSON server; the handler decides the body from the request path+query, the server shuts
/// down when the guard drops
fn json_server<F>(handle: F) -> (String, impl Drop)
where F: Fn(&str) -> (u16, String) + Send + 'static {
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = server.server_addr().to_ip().unwrap();
    let url = format!("http://{addr}/");
    struct Guard(std::sync::Arc<tiny_http::Server>);
    impl Drop for Guard { fn drop(&mut self) { self.0.unblock(); } }
    let server = std::sync::Arc::new(server);
    let guard = Guard(server.clone());
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let (status, body) = handle(req.url());
            let header = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
            let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(status).with_header(header));
        }
    });
    (url, guard)
}

#[test]
fn rest_provider_binds_report_parameters_into_the_url() {
    let (url, _guard) = json_server(|path| {
        if path.contains("region=EU") {
            (200, r#"[{"Name":"Ada"},{"Name":"Linus"}]"#.into())
        } else if path.contains("region=US") {
            (200, r#"[{"Name":"Grace"}]"#.into())
        } else {
            (200, "[]".into())
        }
    });
    let mut engine = Engine::new();
    engine.data_source(RestProvider::new().base("main", &url).into_data_source());
    let html = engine.render_html(&request("rest-request.json")).unwrap();
    assert!(html.contains("Ada") && html.contains("Linus") && !html.contains("Grace"), "default Region=EU");
    let us = engine.render_html(&request("rest-request.json").parameter("Region", "US")).unwrap();
    assert!(us.contains("Grace") && !us.contains("Ada"));
}

#[test]
fn rest_provider_unwraps_a_single_array_property() {
    let (url, _guard) = json_server(|_| (200, r#"{"data":[{"Name":"Ada"}]}"#.into()));
    let mut engine = Engine::new();
    engine.data_source(RestProvider::new().base("main", &url).into_data_source());
    let html = engine.render_html(&request("rest-request.json")).unwrap();
    assert!(html.contains("Ada"));
}

#[test]
fn rest_provider_errors_are_clear() {
    let (url, _guard) = json_server(|_| (500, "oops".into()));
    let mut engine = Engine::new();
    engine.data_source(RestProvider::new().base("other", &url).into_data_source());
    let e = engine.render_html(&request("rest-request.json")).unwrap_err().to_string();
    assert!(e.contains("\"main\" is not registered") && e.contains("other"), "{e}");
}

#[test]
fn rest_provider_reports_http_errors() {
    let (url, _guard) = json_server(|_| (500, "oops".into()));
    let mut engine = Engine::new();
    engine.data_source(RestProvider::new().base("main", &url).into_data_source());
    let e = engine.render_html(&request("rest-request.json")).unwrap_err().to_string();
    assert!(e.contains("500"), "{e}");
}

/// a tiny loopback JSON server for `graphql`: the handler decides the body from the POST request body (so it can
/// inspect `variables`), the server shuts down when the guard drops
fn graphql_server<F>(handle: F) -> (String, impl Drop)
where F: Fn(&str) -> (u16, String) + Send + 'static {
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = server.server_addr().to_ip().unwrap();
    let url = format!("http://{addr}/");
    struct Guard(std::sync::Arc<tiny_http::Server>);
    impl Drop for Guard { fn drop(&mut self) { self.0.unblock(); } }
    let server = std::sync::Arc::new(server);
    let guard = Guard(server.clone());
    std::thread::spawn(move || {
        for mut req in server.incoming_requests() {
            let mut body = String::new();
            let _ = std::io::Read::read_to_string(req.as_reader(), &mut body);
            let (status, resp_body) = handle(&body);
            let header = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
            let _ = req.respond(tiny_http::Response::from_string(resp_body).with_status_code(status).with_header(header));
        }
    });
    (url, guard)
}

#[test]
fn graphql_provider_sends_variables_and_returns_the_single_list_field() {
    let (url, _guard) = graphql_server(|body| {
        let v: serde_json::Value = serde_json::from_str(body).unwrap();
        match v["variables"]["Region"].as_str().unwrap_or("") {
            "EU" => (200, r#"{"data":{"people":[{"Name":"Ada"},{"Name":"Linus"}]}}"#.into()),
            "US" => (200, r#"{"data":{"people":[{"Name":"Grace"}]}}"#.into()),
            _ => (200, r#"{"data":{"people":[]}}"#.into()),
        }
    });
    let mut engine = Engine::new();
    engine.data_source(GraphqlProvider::new().endpoint("main", &url).into_data_source());
    let html = engine.render_html(&request("graphql-request.json")).unwrap();
    assert!(html.contains("Ada") && html.contains("Linus") && !html.contains("Grace"), "default Region=EU");
    let us = engine.render_html(&request("graphql-request.json").parameter("Region", "US")).unwrap();
    assert!(us.contains("Grace") && !us.contains("Ada"));
}

#[test]
fn graphql_provider_unwraps_a_relay_style_nodes_wrapper() {
    let (url, _guard) = graphql_server(|_| (200, r#"{"data":{"people":{"nodes":[{"Name":"Ada"}]}}}"#.into()));
    let mut engine = Engine::new();
    engine.data_source(GraphqlProvider::new().endpoint("main", &url).into_data_source());
    let html = engine.render_html(&request("graphql-request.json")).unwrap();
    assert!(html.contains("Ada"));
}

#[test]
fn graphql_provider_surfaces_graphql_errors() {
    let (url, _guard) = graphql_server(|_| (200, r#"{"errors":[{"message":"field not found"}]}"#.into()));
    let mut engine = Engine::new();
    engine.data_source(GraphqlProvider::new().endpoint("main", &url).into_data_source());
    let e = engine.render_html(&request("graphql-request.json")).unwrap_err().to_string();
    assert!(e.contains("field not found"), "{e}");
}

#[test]
fn graphql_provider_errors_are_clear() {
    let (url, _guard) = graphql_server(|_| (500, "oops".into()));
    let mut engine = Engine::new();
    engine.data_source(GraphqlProvider::new().endpoint("other", &url).into_data_source());
    let e = engine.render_html(&request("graphql-request.json")).unwrap_err().to_string();
    assert!(e.contains("\"main\" is not registered") && e.contains("other"), "{e}");
}

#[test]
fn graphql_provider_reports_http_errors() {
    let (url, _guard) = graphql_server(|_| (500, "oops".into()));
    let mut engine = Engine::new();
    engine.data_source(GraphqlProvider::new().endpoint("main", &url).into_data_source());
    let e = engine.render_html(&request("graphql-request.json")).unwrap_err().to_string();
    assert!(e.contains("500"), "{e}");
}

#[test]
fn bind_named_skips_strings_identifiers_comments_and_globals() {
    let (t, n) = bind_named("select '@no', \"@no\", [@no], @@ROWCOUNT, @A, @b_2 -- @c\n from t /* @d */ where x=@A");
    assert_eq!(n, ["A", "b_2", "A"]);
    assert_eq!(t, "select '@no', \"@no\", [@no], @@ROWCOUNT, ?, ? -- @c\n from t /* @d */ where x=?");
}

#[test]
fn request_builder_and_features() {
    let req = Request::new(json!({ "version": "1.0" })).parameter("A", 1).data("d", vec![json!({ "x": 1 })]).now("2026-01-01T00:00:00Z").tier("pro").grant("g");
    let v: serde_json::Value = serde_json::from_str(&req.to_json()).unwrap();
    assert_eq!(v["parameters"]["A"], 1);
    assert_eq!(v["data"]["d"][0]["x"], 1);
    assert_eq!(v["tier"], "pro");
    assert_eq!(v["grants"][0], "g");
    let f = features_used(&request("invoice-request.json").report_json(), None).unwrap();
    assert!(f["used"].is_array());
}

trait ReportJson { fn report_json(&self) -> serde_json::Value; }
impl ReportJson for Request {
    fn report_json(&self) -> serde_json::Value { serde_json::from_str::<serde_json::Value>(&self.to_json()).unwrap()["report"].clone() }
}

#[test]
fn engine_can_be_shared_between_threads() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Engine>();
    assert_send_sync::<Request>();
}
