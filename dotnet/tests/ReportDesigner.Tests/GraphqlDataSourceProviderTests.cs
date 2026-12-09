using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
using Xunit;

namespace ReportDesigner.Tests
{
    // Exercises GraphqlDataSourceProvider against a real loopback HTTP server (System.Net.HttpListener), the
    // same way the Rust/Node/Python/PHP SDKs test their ready-made GraphQL providers.
    public class GraphqlDataSourceProviderTests : IDisposable
    {
        private HttpListener? _listener;
        private readonly List<string> _requestBodies = new List<string>();

        private static int FreePort()
        {
            var l = new TcpListener(IPAddress.Loopback, 0);
            l.Start();
            var port = ((IPEndPoint)l.LocalEndpoint).Port;
            l.Stop();
            return port;
        }

        private string Start(Func<string, (int status, string body)> handler)
        {
            var port = FreePort();
            var listener = new HttpListener();
            listener.Prefixes.Add($"http://127.0.0.1:{port}/");
            listener.Start();
            _listener = listener;
            _ = Task.Run(async () =>
            {
                while (listener.IsListening)
                {
                    HttpListenerContext ctx;
                    try { ctx = await listener.GetContextAsync(); }
                    catch { return; }
                    string requestBody;
                    using (var reader = new StreamReader(ctx.Request.InputStream, Encoding.UTF8))
                        requestBody = await reader.ReadToEndAsync();
                    lock (_requestBodies) _requestBodies.Add(requestBody);
                    var (status, body) = handler(requestBody);
                    var bytes = Encoding.UTF8.GetBytes(body);
                    ctx.Response.StatusCode = status;
                    ctx.Response.ContentType = "application/json";
                    ctx.Response.ContentLength64 = bytes.Length;
                    await ctx.Response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
                    ctx.Response.OutputStream.Close();
                }
            });
            return $"http://127.0.0.1:{port}/";
        }

        public void Dispose() => _listener?.Stop();

        [Fact]
        public void Sends_variables_and_returns_the_single_list_field()
        {
            var baseUrl = Start(body => body.Contains("\"Region\":\"EU\"")
                ? (200, "{\"data\":{\"people\":[{\"Name\":\"Ada\"},{\"Name\":\"Linus\"}]}}")
                : body.Contains("\"Region\":\"US\"") ? (200, "{\"data\":{\"people\":[{\"Name\":\"Grace\"}]}}") : (200, "{\"data\":{\"people\":[]}}"));
            var p = new GraphqlDataSourceProvider().Register("main", baseUrl);
            var rows = p.Load(new DataSourceRequest
            {
                Name = "q", Type = "graphql", Query = "query($Region: String) { people(region: $Region) { Name } }",
                Parameters = new Dictionary<string, object?> { ["Region"] = "EU" },
            }).ToList();
            Assert.Equal(2, rows.Count);
            Assert.Equal("Ada", rows[0]["Name"]);
            lock (_requestBodies) Assert.Contains(_requestBodies, b => b.Contains("people(region: $Region)"));
        }

        [Fact]
        public void Unwraps_a_relay_style_nodes_wrapper()
        {
            var baseUrl = Start(_ => (200, "{\"data\":{\"people\":{\"nodes\":[{\"Name\":\"Ada\"}]}}}"));
            var p = new GraphqlDataSourceProvider().Register("main", baseUrl);
            var rows = p.Load(new DataSourceRequest { Name = "q", Type = "graphql", Query = "x" }).ToList();
            Assert.Single(rows);
            Assert.Equal("Ada", rows[0]["Name"]);
        }

        [Fact]
        public void Surfaces_graphql_errors()
        {
            var baseUrl = Start(_ => (200, "{\"errors\":[{\"message\":\"bad field\"}]}"));
            var p = new GraphqlDataSourceProvider().Register("main", baseUrl);
            var ex = Assert.Throws<InvalidOperationException>(() => p.Load(new DataSourceRequest { Name = "q", Type = "graphql", Query = "x" }).ToList());
            Assert.Contains("bad field", ex.Message);
        }

        [Fact]
        public void Reports_http_errors_clearly()
        {
            var baseUrl = Start(_ => (500, "{\"error\":\"boom\"}"));
            var p = new GraphqlDataSourceProvider().Register("main", baseUrl);
            var ex = Assert.Throws<HttpRequestException>(() => p.Load(new DataSourceRequest { Name = "q", Type = "graphql", Query = "x" }).ToList());
            Assert.Contains("HTTP 500", ex.Message);
        }

        [Fact]
        public void Errors_for_unknown_connection_non_graphql_source_and_missing_query()
        {
            var p = new GraphqlDataSourceProvider().Register("main", "http://127.0.0.1:1/");
            var ex1 = Assert.Throws<InvalidOperationException>(() =>
                p.Load(new DataSourceRequest { Name = "q", Type = "graphql", Connection = "zzz", Query = "x" }).ToList());
            Assert.Contains("'zzz'", ex1.Message);
            var ex2 = Assert.Throws<NotSupportedException>(() =>
                p.Load(new DataSourceRequest { Name = "q", Type = "rest", Query = "x" }).ToList());
            Assert.Contains("not supported", ex2.Message);
            var ex3 = Assert.Throws<InvalidOperationException>(() =>
                p.Load(new DataSourceRequest { Name = "q", Type = "graphql" }).ToList());
            Assert.Contains("has no query", ex3.Message);
        }

        [Fact]
        public void Requires_data_to_have_exactly_one_field()
        {
            var baseUrl = Start(_ => (200, "{\"data\":{\"a\":1,\"b\":2}}"));
            var p = new GraphqlDataSourceProvider().Register("main", baseUrl);
            var ex = Assert.Throws<InvalidOperationException>(() => p.Load(new DataSourceRequest { Name = "q", Type = "graphql", Query = "x" }).ToList());
            Assert.Contains("exactly one field", ex.Message);
            Assert.Contains("has 2", ex.Message);
        }

        [Fact]
        public void Supports_a_custom_fetch_function()
        {
            var p = new GraphqlDataSourceProvider().Register("x",
                (GraphqlDataSourceProvider.Fetch)(bodyJson => "{\"data\":{\"people\":[{\"body\":" + bodyJson + "}]}}"));
            var rows = p.Load(new DataSourceRequest
            {
                Name = "q", Type = "graphql", Query = "x",
                Parameters = new Dictionary<string, object?> { ["Region"] = "US" },
            }).ToList();
            var body = (IDictionary<string, object?>)rows[0]["body"]!;
            var variables = (IDictionary<string, object?>)body["variables"]!;
            Assert.Equal("US", variables["Region"]);
        }
    }
}
