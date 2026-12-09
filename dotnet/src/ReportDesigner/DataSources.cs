using System;
using System.Collections.Generic;
using System.Data;
using System.Data.Common;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ReportDesigner
{
    /// <summary>What the engine asks the host for: one data source of a (sub)report, with the parameters in effect.</summary>
    public sealed class DataSourceRequest
    {
        public string Name { get; set; } = "";
        public string Type { get; set; } = "";
        /// <summary>Connection name from the report definition (null = the provider's default).</summary>
        public string? Connection { get; set; }
        public string? Query { get; set; }
        /// <summary>Report parameters, keyed by name (case-sensitive as in the report). Dates arrive as ISO-8601 strings.</summary>
        public IReadOnlyDictionary<string, object?> Parameters { get; set; } = new Dictionary<string, object?>();
    }

    public interface IDataSourceProvider
    {
        /// <summary>Return the rows (column name -> value). Throw to fail the render with your message.</summary>
        IEnumerable<IDictionary<string, object?>> Load(DataSourceRequest request);
    }

    /// <summary>
    /// ADO.NET provider: works with every database that has an ADO.NET driver (SQL Server, SQLite, PostgreSQL, MySQL, Oracle, ...).
    /// A report's <c>query</c> uses <c>@Name</c> parameters, bound from report parameters of the same name (case-insensitive).
    /// </summary>
    /// <example>
    /// engine.Connections.Register("main", () => new SqlConnection(cs));          // SQL Server
    /// engine.Connections.Register("local", () => new SqliteConnection("Data Source=app.db"));
    /// </example>
    public sealed class DbDataSourceProvider : IDataSourceProvider
    {
        private static readonly Regex ParamRef = new Regex(@"(?<![@\w])@([A-Za-z_][A-Za-z0-9_]*)", RegexOptions.Compiled);
        private readonly Dictionary<string, Func<DbConnection>> _factories = new Dictionary<string, Func<DbConnection>>(StringComparer.OrdinalIgnoreCase);
        private string? _default;

        /// <summary>Register a connection factory. The first one registered is the default for sources without a <c>connection</c>.</summary>
        public DbDataSourceProvider Register(string name, Func<DbConnection> factory)
        {
            _factories[name] = factory ?? throw new ArgumentNullException(nameof(factory));
            _default ??= name;
            return this;
        }

        public int CommandTimeoutSeconds { get; set; } = 60;

        public IEnumerable<IDictionary<string, object?>> Load(DataSourceRequest r)
        {
            if (!string.Equals(r.Type, "sql", StringComparison.OrdinalIgnoreCase))
                throw new NotSupportedException("data source '" + r.Name + "': type '" + r.Type + "' is not supported by DbDataSourceProvider");
            if (string.IsNullOrWhiteSpace(r.Query)) throw new InvalidOperationException("data source '" + r.Name + "' has no query");
            var conn = r.Connection ?? _default;
            if (conn == null || !_factories.TryGetValue(conn, out var factory))
                throw new InvalidOperationException("data source '" + r.Name + "': connection '" + (conn ?? "(default)") + "' is not registered (Connections.Register)");

            var rows = new List<IDictionary<string, object?>>();
            using var c = factory();
            if (c.State != ConnectionState.Open) c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText = r.Query;
            cmd.CommandTimeout = CommandTimeoutSeconds;
            var bound = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (Match m in ParamRef.Matches(r.Query!))
            {
                var name = m.Groups[1].Value;
                if (!bound.Add(name)) continue;
                object? val = null;
                foreach (var kv in r.Parameters) if (string.Equals(kv.Key, name, StringComparison.OrdinalIgnoreCase)) { val = kv.Value; break; }
                var p = cmd.CreateParameter();
                p.ParameterName = "@" + name;
                p.Value = val ?? DBNull.Value;
                cmd.Parameters.Add(p);
            }
            using var rd = cmd.ExecuteReader();
            var names = new string[rd.FieldCount];
            for (var i = 0; i < names.Length; i++) names[i] = rd.GetName(i);
            while (rd.Read())
            {
                var row = new Dictionary<string, object?>(names.Length);
                for (var i = 0; i < names.Length; i++) row[names[i]] = rd.IsDBNull(i) ? null : rd.GetValue(i);
                rows.Add(row);
            }
            return rows;
        }
    }

    /// <summary>
    /// Ready-made provider for <c>rest</c> data sources: an HTTP GET to a JSON endpoint, via <see cref="HttpClient"/>.
    /// </summary>
    /// <example>
    /// var rest = new HttpDataSourceProvider().Register("main", "https://api.example.com/");
    /// var engine = new ReportEngine(rest);
    /// </example>
    public sealed class HttpDataSourceProvider : IDataSourceProvider
    {
        /// <summary>Fetches the JSON response body yourself (auth headers, another method, pagination, a mock in tests, ...).
        /// <paramref name="url"/> is the resolved request URL (query already substituted).</summary>
        public delegate string Fetch(string url, IReadOnlyDictionary<string, object?> parameters);

        private readonly Dictionary<string, object> _connections = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase); // string base URL, or a Fetch
        private string? _default;
        private readonly HttpClient _http;

        /// <param name="httpClient">Reused for every request; pass your own for custom headers/handlers/timeouts, or omit for a default one.</param>
        public HttpDataSourceProvider(HttpClient? httpClient = null)
        {
            _http = httpClient ?? new HttpClient();
        }

        /// <summary>Register a connection's base URL. <c>query</c> is joined onto it unless <c>query</c> is itself an absolute URL.
        /// The first connection registered is the default for sources without a <c>connection</c>.</summary>
        public HttpDataSourceProvider Register(string name, string baseUrl)
        {
            _connections[name] = baseUrl ?? throw new ArgumentNullException(nameof(baseUrl));
            _default ??= name;
            return this;
        }

        /// <summary>Register a connection that fetches the JSON body itself.</summary>
        public HttpDataSourceProvider Register(string name, Fetch fetch)
        {
            _connections[name] = fetch ?? throw new ArgumentNullException(nameof(fetch));
            _default ??= name;
            return this;
        }

        public IEnumerable<IDictionary<string, object?>> Load(DataSourceRequest r)
        {
            if (!string.Equals(r.Type, "rest", StringComparison.OrdinalIgnoreCase))
                throw new NotSupportedException("data source '" + r.Name + "': type '" + r.Type + "' is not supported by HttpDataSourceProvider");
            if (string.IsNullOrEmpty(r.Query)) throw new InvalidOperationException("data source '" + r.Name + "' has no query");
            var conn = r.Connection ?? _default;
            if (conn == null || !_connections.TryGetValue(conn, out var entry))
                throw new InvalidOperationException("data source '" + r.Name + "': connection '" + (conn ?? "(default)") + "' is not registered (Register)");

            var path = Substitute(r.Query!, r.Parameters);
            string body;
            if (entry is Fetch fetch)
            {
                body = fetch(path, r.Parameters);
            }
            else
            {
                var url = Join((string)entry, path);
                var resp = _http.GetAsync(url).GetAwaiter().GetResult();
                body = resp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                if (!resp.IsSuccessStatusCode) throw new HttpRequestException("GET " + url + ": HTTP " + (int)resp.StatusCode);
            }

            using var doc = JsonDocument.Parse(body);
            return RowsOf(doc.RootElement, r.Name);
        }

        private static string Join(string baseUrl, string path)
        {
            if (string.IsNullOrEmpty(path)) return baseUrl;
            if (Uri.IsWellFormedUriString(path, UriKind.Absolute)) return path;
            return baseUrl.TrimEnd('/') + "/" + path.TrimStart('/');
        }

        private static List<IDictionary<string, object?>> RowsOf(JsonElement root, string source)
        {
            JsonElement arr;
            if (root.ValueKind == JsonValueKind.Array)
            {
                arr = root;
            }
            else if (root.ValueKind == JsonValueKind.Object)
            {
                JsonElement? found = null;
                foreach (var prop in root.EnumerateObject())
                {
                    if (prop.Value.ValueKind == JsonValueKind.Array)
                    {
                        if (found != null) throw new InvalidOperationException("source '" + source + "': REST response is a JSON object with more than one array property; return the array directly or narrow it to one");
                        found = prop.Value;
                    }
                }
                if (found == null) throw new InvalidOperationException("source '" + source + "': REST response is a JSON object with no array property");
                arr = found.Value;
            }
            else
            {
                throw new InvalidOperationException("source '" + source + "': REST response is not a JSON array");
            }
            var rows = new List<IDictionary<string, object?>>();
            foreach (var item in arr.EnumerateArray())
            {
                var row = new Dictionary<string, object?>();
                if (item.ValueKind == JsonValueKind.Object)
                {
                    foreach (var p in item.EnumerateObject()) row[p.Name] = FromJson(p.Value);
                }
                rows.Add(row);
            }
            return rows;
        }

        private static object? FromJson(JsonElement e)
        {
            switch (e.ValueKind)
            {
                case JsonValueKind.String: return e.GetString();
                case JsonValueKind.True: return true;
                case JsonValueKind.False: return false;
                case JsonValueKind.Number: return e.TryGetInt64(out var l) ? (object)l : e.GetDouble();
                case JsonValueKind.Null: return null;
                case JsonValueKind.Object:
                    {
                        var o = new Dictionary<string, object?>();
                        foreach (var p in e.EnumerateObject()) o[p.Name] = FromJson(p.Value);
                        return o;
                    }
                case JsonValueKind.Array:
                    return e.EnumerateArray().Select(FromJson).ToList();
                default: return e.GetRawText();
            }
        }

        /// <summary>Replaces <c>@Name</c> (outside quoted strings) with the URL-encoded value of <c>Parameters[Name]</c> (missing/null -&gt; "").</summary>
        public static string Substitute(string text, IReadOnlyDictionary<string, object?> parameters)
        {
            var sb = new StringBuilder();
            int i = 0, n = text.Length;
            while (i < n)
            {
                char c = text[i];
                if (c == '\'' || c == '"')
                {
                    int j = i + 1;
                    while (j < n && text[j] != c) j++;
                    int e = Math.Min(j + 1, n);
                    sb.Append(text, i, e - i);
                    i = e;
                }
                else if (c == '@' && i + 1 < n && (char.IsLetter(text[i + 1]) || text[i + 1] == '_')
                    && !(i > 0 && (text[i - 1] == '@' || char.IsLetterOrDigit(text[i - 1]) || text[i - 1] == '_')))
                {
                    int j = i + 1;
                    while (j < n && (char.IsLetterOrDigit(text[j]) || text[j] == '_')) j++;
                    var name = text.Substring(i + 1, j - i - 1);
                    object? val = null;
                    foreach (var kv in parameters) if (string.Equals(kv.Key, name, StringComparison.OrdinalIgnoreCase)) { val = kv.Value; break; }
                    sb.Append(val == null ? "" : Uri.EscapeDataString(Convert.ToString(val, System.Globalization.CultureInfo.InvariantCulture) ?? ""));
                    i = j;
                }
                else { sb.Append(c); i++; }
            }
            return sb.ToString();
        }
    }

    /// <summary>Ready-made <see cref="IDataSourceProvider"/> for <c>graphql</c> sources: a POST of
    /// <c>{"query": ..., "variables": ...}</c> to a GraphQL endpoint.
    ///
    /// The report's <c>Connection</c> names a registered entry (null/empty = the first one registered).
    /// <c>Query</c> is the GraphQL query text itself (not a URL). Report parameters are sent as GraphQL
    /// <c>variables</c>, matched by name — the query declares which ones it wants
    /// (<c>query($Region: String) { ... }</c>); parameters the query doesn't reference are simply ignored by the
    /// server. The response must be <c>{"data": {...}}</c> with no (or an empty) top-level <c>errors</c> array;
    /// <c>data</c> must have exactly one field (the query's result), which must be an array, or an object with
    /// exactly one array-valued property (one level deep, for Relay-style <c>{"people": {"nodes": [...]}}</c>
    /// wrappers).</summary>
    public sealed class GraphqlDataSourceProvider : IDataSourceProvider
    {
        /// <summary>Sends the request yourself (auth headers, a mock in tests, ...) and returns the parsed JSON response.</summary>
        public delegate string Fetch(string requestBodyJson);

        private readonly Dictionary<string, object> _connections = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase); // string endpoint URL, or a Fetch
        private string? _default;
        private readonly HttpClient _http;

        /// <param name="httpClient">Reused for every request; pass your own for custom headers/handlers/timeouts, or omit for a default one.</param>
        public GraphqlDataSourceProvider(HttpClient? httpClient = null)
        {
            _http = httpClient ?? new HttpClient();
        }

        /// <summary>Register a connection's endpoint URL. The first connection registered is the default for sources without a <c>connection</c>.</summary>
        public GraphqlDataSourceProvider Register(string name, string endpointUrl)
        {
            _connections[name] = endpointUrl ?? throw new ArgumentNullException(nameof(endpointUrl));
            _default ??= name;
            return this;
        }

        /// <summary>Register a connection that sends the request itself.</summary>
        public GraphqlDataSourceProvider Register(string name, Fetch fetch)
        {
            _connections[name] = fetch ?? throw new ArgumentNullException(nameof(fetch));
            _default ??= name;
            return this;
        }

        public IEnumerable<IDictionary<string, object?>> Load(DataSourceRequest r)
        {
            if (!string.Equals(r.Type, "graphql", StringComparison.OrdinalIgnoreCase))
                throw new NotSupportedException("data source '" + r.Name + "': type '" + r.Type + "' is not supported by GraphqlDataSourceProvider");
            if (string.IsNullOrEmpty(r.Query)) throw new InvalidOperationException("data source '" + r.Name + "' has no query");
            var conn = r.Connection ?? _default;
            if (conn == null || !_connections.TryGetValue(conn, out var entry))
                throw new InvalidOperationException("data source '" + r.Name + "': connection '" + (conn ?? "(default)") + "' is not registered (Register)");

            string requestBodyJson;
            using (var ms = new MemoryStream())
            {
                using (var w = new Utf8JsonWriter(ms))
                {
                    w.WriteStartObject();
                    w.WriteString("query", r.Query);
                    w.WritePropertyName("variables");
                    JsonValues.WriteObject(w, r.Parameters);
                    w.WriteEndObject();
                }
                requestBodyJson = Encoding.UTF8.GetString(ms.ToArray());
            }

            string body;
            if (entry is Fetch fetch)
            {
                body = fetch(requestBodyJson);
            }
            else
            {
                var url = (string)entry;
                var content = new StringContent(requestBodyJson, Encoding.UTF8, "application/json");
                var resp = _http.PostAsync(url, content).GetAwaiter().GetResult();
                body = resp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                if (!resp.IsSuccessStatusCode) throw new HttpRequestException("POST " + url + ": HTTP " + (int)resp.StatusCode);
            }

            using var doc = JsonDocument.Parse(body);
            return DataOf(doc.RootElement, r.Name);
        }

        private static List<IDictionary<string, object?>> DataOf(JsonElement root, string source)
        {
            if (root.ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException("source '" + source + "': GraphQL response is not a JSON object");
            if (root.TryGetProperty("errors", out var errors) && errors.ValueKind == JsonValueKind.Array && errors.GetArrayLength() > 0)
            {
                var first = errors.EnumerateArray().First();
                string message = first.ValueKind == JsonValueKind.Object && first.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String
                    ? m.GetString()!
                    : "(no message)";
                throw new InvalidOperationException("source '" + source + "': GraphQL errors (" + errors.GetArrayLength() + "): " + message);
            }
            if (!root.TryGetProperty("data", out var data))
                throw new InvalidOperationException("source '" + source + "': GraphQL response has no \"data\"");
            if (data.ValueKind == JsonValueKind.Null)
                throw new InvalidOperationException("source '" + source + "': GraphQL response's \"data\" is null");
            if (data.ValueKind != JsonValueKind.Object)
                throw new InvalidOperationException("source '" + source + "': GraphQL response's \"data\" is not a JSON object");
            var fields = data.EnumerateObject().ToList();
            if (fields.Count != 1)
                throw new InvalidOperationException("source '" + source + "': GraphQL response's \"data\" must have exactly one field (the query's result), has " + fields.Count);
            return UnwrapRows(fields[0].Value, source);
        }

        private static List<IDictionary<string, object?>> UnwrapRows(JsonElement value, string source)
        {
            JsonElement arr;
            if (value.ValueKind == JsonValueKind.Array)
            {
                arr = value;
            }
            else if (value.ValueKind == JsonValueKind.Object)
            {
                JsonElement? found = null;
                foreach (var prop in value.EnumerateObject())
                {
                    if (prop.Value.ValueKind == JsonValueKind.Array)
                    {
                        if (found != null) throw new InvalidOperationException("source '" + source + "': GraphQL query result has more than one array property; narrow the query to one list field");
                        found = prop.Value;
                    }
                }
                if (found == null) throw new InvalidOperationException("source '" + source + "': GraphQL query result has no array property");
                arr = found.Value;
            }
            else
            {
                throw new InvalidOperationException("source '" + source + "': GraphQL query result is not a list");
            }
            var rows = new List<IDictionary<string, object?>>();
            foreach (var item in arr.EnumerateArray())
            {
                var row = new Dictionary<string, object?>();
                if (item.ValueKind == JsonValueKind.Object)
                {
                    foreach (var p in item.EnumerateObject()) row[p.Name] = FromJson(p.Value);
                }
                rows.Add(row);
            }
            return rows;
        }

        private static object? FromJson(JsonElement e)
        {
            switch (e.ValueKind)
            {
                case JsonValueKind.String: return e.GetString();
                case JsonValueKind.True: return true;
                case JsonValueKind.False: return false;
                case JsonValueKind.Number: return e.TryGetInt64(out var l) ? (object)l : e.GetDouble();
                case JsonValueKind.Null: return null;
                case JsonValueKind.Object:
                    {
                        var o = new Dictionary<string, object?>();
                        foreach (var p in e.EnumerateObject()) o[p.Name] = FromJson(p.Value);
                        return o;
                    }
                case JsonValueKind.Array:
                    return e.EnumerateArray().Select(FromJson).ToList();
                default: return e.GetRawText();
            }
        }
    }

    internal static class DataCallbacks
    {
        // runs on the thread that called rd_render; must never throw into native code
        internal static int Handle(IDataSourceProvider provider, IntPtr dsJson, IntPtr paramsJson, IntPtr sink)
        {
            try
            {
                using var ds = JsonDocument.Parse(Native.ReadZ(dsJson));
                using var pj = JsonDocument.Parse(Native.ReadZ(paramsJson));
                var pars = new Dictionary<string, object?>();
                foreach (var p in pj.RootElement.EnumerateObject()) pars[p.Name] = FromJson(p.Value);
                string? Str(string n) => ds.RootElement.TryGetProperty(n, out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null;
                var req = new DataSourceRequest { Name = Str("name") ?? "", Type = Str("type") ?? "", Connection = Str("connection"), Query = Str("query"), Parameters = pars };
                var rows = provider.Load(req);
                using var ms = new MemoryStream();
                using (var w = new Utf8JsonWriter(ms)) JsonValues.WriteRows(w, rows);
                var bytes = ms.ToArray();
                Native.rd_sink_write(sink, bytes, (UIntPtr)bytes.Length);
                return 0;
            }
            catch (Exception ex)
            {
                var msg = Encoding.UTF8.GetBytes(ex.GetBaseException().Message);
                Native.rd_sink_write(sink, msg, (UIntPtr)msg.Length);
                return 1;
            }
        }

        private static object? FromJson(JsonElement e)
        {
            switch (e.ValueKind)
            {
                case JsonValueKind.String: return e.GetString();
                case JsonValueKind.True: return true;
                case JsonValueKind.False: return false;
                case JsonValueKind.Number: return e.TryGetInt64(out var l) ? (object)l : e.GetDouble();
                default: return e.ValueKind == JsonValueKind.Null || e.ValueKind == JsonValueKind.Undefined ? null : e.GetRawText();
            }
        }
    }
}
