import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from reportdesigner import GraphqlProvider, ReportEngine

FX = Path(__file__).resolve().parents[2] / "fixtures"
GQL = json.loads((FX / "graphql-request.json").read_text("utf-8"))


class _Server:
    """A loopback JSON server; `handle(body) -> (status, body)` decides the response from the parsed POST body."""

    def __init__(self, handle):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                status, resp_body = outer.handle(body)
                data = resp_body.encode("utf-8")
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


class GraphqlProviderTests(unittest.TestCase):
    def test_sends_variables_and_returns_the_single_list_field(self):
        def handle(body):
            region = (body.get("variables") or {}).get("Region")
            if region == "EU":
                return 200, '{"data":{"people":[{"Name":"Ada"},{"Name":"Linus"}]}}'
            if region == "US":
                return 200, '{"data":{"people":[{"Name":"Grace"}]}}'
            return 200, '{"data":{"people":[]}}'

        s = _Server(handle)
        try:
            with ReportEngine(data_source=GraphqlProvider({"main": s.url})) as e:
                html = e.render(GQL)
                self.assertIn("Ada", html)
                self.assertIn("Linus", html)
                self.assertNotIn("Grace", html)
                self.assertIn("Grace", e.render({**GQL, "parameters": {"Region": "US"}}))
        finally:
            s.close()

    def test_unwraps_a_relay_style_nodes_wrapper(self):
        s = _Server(lambda body: (200, '{"data":{"people":{"nodes":[{"Name":"Ada"}]}}}'))
        try:
            with ReportEngine(data_source=GraphqlProvider({"main": s.url})) as e:
                self.assertIn("Ada", e.render(GQL))
        finally:
            s.close()

    def test_surfaces_graphql_errors(self):
        s = _Server(lambda body: (200, '{"errors":[{"message":"bad field"}]}'))
        try:
            with ReportEngine(data_source=GraphqlProvider({"main": s.url})) as e:
                with self.assertRaisesRegex(Exception, "bad field"):
                    e.render(GQL)
        finally:
            s.close()

    def test_errors(self):
        s = _Server(lambda body: (500, "oops"))
        try:
            p = GraphqlProvider({"a": s.url})
            with self.assertRaisesRegex(ValueError, 'connection "zzz" is not registered'):
                p({"name": "q", "type": "graphql", "connection": "zzz", "query": "x"}, {})
            with self.assertRaisesRegex(ValueError, 'only "graphql"'):
                p({"name": "q", "type": "rest"}, {})
            with self.assertRaises(ValueError):
                GraphqlProvider({})
            p2 = GraphqlProvider({"main": s.url})
            with self.assertRaisesRegex(ValueError, "no query"):
                p2({"name": "q", "type": "graphql"}, {})
            with self.assertRaisesRegex(ValueError, "HTTP 500"):
                p2({"name": "q", "type": "graphql", "query": "x"}, {})
        finally:
            s.close()

    def test_data_must_have_exactly_one_field(self):
        s = _Server(lambda body: (200, '{"data":{"a":1,"b":2}}'))
        try:
            p = GraphqlProvider({"main": s.url})
            with self.assertRaisesRegex(ValueError, "exactly one field.*has 2"):
                p({"name": "q", "type": "graphql", "query": "x"}, {})
        finally:
            s.close()

    def test_custom_connection_function(self):
        p = GraphqlProvider({"x": lambda body: {"data": {"people": [{"q": body["query"], "r": body["variables"].get("Region")}]}}})
        rows = p({"name": "q", "type": "graphql", "query": "query($Region: String) { people(region: $Region) { Name } }"}, {"Region": "EU"})
        self.assertEqual(rows, [{"q": "query($Region: String) { people(region: $Region) { Name } }", "r": "EU"}])


if __name__ == "__main__":
    unittest.main()
