import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from reportdesigner import ReportEngine, RestProvider, substitute

FX = Path(__file__).resolve().parents[2] / "fixtures"
REST = json.loads((FX / "rest-request.json").read_text("utf-8"))


class _Server:
    """A loopback JSON server; `handle(path) -> (status, body)` decides the response."""

    def __init__(self, handle):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                status, body = outer.handle(self.path)
                data = body.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        self.handle = handle
        self.httpd = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d/" % self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.thread.join()


class RestProviderTests(unittest.TestCase):
    def test_binds_report_parameters_into_the_url(self):
        def handle(path):
            if "region=EU" in path:
                return 200, '[{"Name":"Ada"},{"Name":"Linus"}]'
            if "region=US" in path:
                return 200, '[{"Name":"Grace"}]'
            return 200, "[]"

        s = _Server(handle)
        try:
            with ReportEngine(data_source=RestProvider({"main": s.url})) as e:
                html = e.render(REST)
                self.assertIn("Ada", html)
                self.assertIn("Linus", html)
                self.assertNotIn("Grace", html)
                self.assertIn("Grace", e.render({**REST, "parameters": {"Region": "US"}}))
        finally:
            s.close()

    def test_unwraps_a_single_array_property(self):
        s = _Server(lambda path: (200, '{"data":[{"Name":"Ada"}]}'))
        try:
            with ReportEngine(data_source=RestProvider({"main": s.url})) as e:
                self.assertIn("Ada", e.render(REST))
        finally:
            s.close()

    def test_errors(self):
        s = _Server(lambda path: (500, "oops"))
        try:
            p = RestProvider({"a": s.url})
            with self.assertRaisesRegex(ValueError, 'connection "zzz" is not registered'):
                p({"name": "q", "type": "rest", "connection": "zzz", "query": "x"}, {})
            with self.assertRaisesRegex(ValueError, 'only "rest"'):
                p({"name": "q", "type": "sql"}, {})
            with self.assertRaises(ValueError):
                RestProvider({})
            p2 = RestProvider({"main": s.url})
            with self.assertRaisesRegex(ValueError, "HTTP 500"):
                p2({"name": "q", "type": "rest", "query": "x"}, {})
        finally:
            s.close()

    def test_custom_connection_function(self):
        p = RestProvider({"x": lambda url, params: [{"url": url, "region": params.get("Region")}]})
        rows = p({"name": "q", "type": "rest", "query": "people?r=@Region"}, {"Region": "EU"})
        self.assertEqual(rows, [{"url": "people?r=EU", "region": "EU"}])

    def test_substitute_skips_quoted_strings(self):
        self.assertEqual(substitute("a/@Name/'@no'/b", {"Name": "A B"}), "a/A%20B/'@no'/b")


if __name__ == "__main__":
    unittest.main()
