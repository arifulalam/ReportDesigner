using System;
using System.Collections.Generic;
using System.Data;
using System.Data.Common;
using System.IO;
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
