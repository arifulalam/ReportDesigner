using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
using Xunit;

namespace ReportDesigner.Tests
{
    // Exercises HttpDataSourceProvider against a real loopback HTTP server (System.Net.HttpListener), the
    // same way the Rust/Node/Python/PHP SDKs test their ready-made REST providers.
    public class RestDataSourceProviderTests : IDisposable
    {
        private HttpListener? _listener;
        private readonly List<string> _requestedPaths = new List<string>();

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
                    lock (_requestedPaths) _requestedPaths.Add(ctx.Request.Url!.AbsolutePath);
                    var (status, body) = handler(ctx.Request.Url!.AbsolutePath);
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
        public void Substitute_skips_quoted_strings_and_url_encodes()
        {
            var ps = new Dictionary<string, object?> { ["Region"] = "E U/x" };
            var outp = HttpDataSourceProvider.Substitute("'@no' customers/@Region?x=@Missing", ps);
            Assert.Equal("'@no' customers/E%20U%2Fx?x=", outp);
        }

        [Fact]
        public void Binds_report_parameters_into_the_url_and_returns_rows()
        {
            var baseUrl = Start(_ => (200, "[{\"Name\":\"Ada\"},{\"Name\":\"Linus\"}]"));
            var p = new HttpDataSourceProvider().Register("main", baseUrl);
            var rows = p.Load(new DataSourceRequest
            {
                Name = "q", Type = "rest", Query = "customers/@Region",
                Parameters = new Dictionary<string, object?> { ["Region"] = "EU" },
            }).ToList();
            Assert.Equal(2, rows.Count);
            Assert.Equal("Ada", rows[0]["Name"]);
            lock (_requestedPaths) Assert.Contains("/customers/EU", _requestedPaths);
        }

        [Fact]
        public void Unwraps_a_single_array_property()
        {
            var baseUrl = Start(_ => (200, "{\"data\":[{\"Name\":\"Ada\"}],\"meta\":{\"n\":1}}"));
            var p = new HttpDataSourceProvider().Register("main", baseUrl);
            var rows = p.Load(new DataSourceRequest { Name = "q", Type = "rest", Query = "x" }).ToList();
            Assert.Single(rows);
            Assert.Equal("Ada", rows[0]["Name"]);
        }

        [Fact]
        public void Reports_http_errors_clearly()
        {
            var baseUrl = Start(_ => (500, "{\"error\":\"boom\"}"));
            var p = new HttpDataSourceProvider().Register("main", baseUrl);
            var ex = Assert.Throws<HttpRequestException>(() => p.Load(new DataSourceRequest { Name = "q", Type = "rest", Query = "x" }).ToList());
            Assert.Contains("HTTP 500", ex.Message);
        }

        [Fact]
        public void Errors_for_unknown_connection_and_non_rest_source()
        {
            var p = new HttpDataSourceProvider().Register("main", "http://127.0.0.1:1/");
            var ex1 = Assert.Throws<InvalidOperationException>(() =>
                p.Load(new DataSourceRequest { Name = "q", Type = "rest", Connection = "zzz", Query = "x" }).ToList());
            Assert.Contains("'zzz'", ex1.Message);
            var ex2 = Assert.Throws<NotSupportedException>(() =>
                p.Load(new DataSourceRequest { Name = "q", Type = "sql", Query = "x" }).ToList());
            Assert.Contains("not supported", ex2.Message);
        }

        [Fact]
        public void Supports_a_custom_fetch_function()
        {
            var p = new HttpDataSourceProvider().Register("x", (HttpDataSourceProvider.Fetch)((url, ps) => $"[{{\"url\":\"{url}\"}}]"));
            var rows = p.Load(new DataSourceRequest
            {
                Name = "q", Type = "rest", Query = "customers/@Region",
                Parameters = new Dictionary<string, object?> { ["Region"] = "US" },
            }).ToList();
            Assert.Equal("customers/US", rows[0]["url"]);
        }
    }
}
