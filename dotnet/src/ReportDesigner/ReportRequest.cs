using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;

namespace ReportDesigner
{
    /// <summary>One render job: a report definition plus parameters and (optionally) in-memory data.</summary>
    public sealed class ReportRequest
    {
        public ReportRequest(string reportJson) { ReportJson = reportJson ?? throw new ArgumentNullException(nameof(reportJson)); }

        /// <summary>Load a .report.json file.</summary>
        public static ReportRequest FromFile(string path) => new ReportRequest(File.ReadAllText(path, Encoding.UTF8));

        public string ReportJson { get; }
        public IDictionary<string, object?> Parameters { get; } = new Dictionary<string, object?>();
        /// <summary>Rows for <c>memory</c> data sources, by source name. SQL sources are fetched through <see cref="ReportEngine.DataSources"/>.</summary>
        public IDictionary<string, IEnumerable<IDictionary<string, object?>>> Data { get; } = new Dictionary<string, IEnumerable<IDictionary<string, object?>>>();
        /// <summary>Subreport definitions, keyed by the reference used in the parent report (e.g. "region.subreport.json").</summary>
        public IDictionary<string, string> Subreports { get; } = new Dictionary<string, string>();
        /// <summary>Clock for Today()/Now(); defaults to the current time.</summary>
        public DateTime? Now { get; set; }
        /// <summary>"community" | "pro" | "enterprise"; null skips licence checks.</summary>
        public string? Tier { get; set; }
        public IList<string> Grants { get; } = new List<string>();

        public ReportRequest Param(string name, object? value) { Parameters[name] = value; return this; }
        public ReportRequest Subreport(string reference, string json) { Subreports[reference] = json; return this; }

        public string ToJson()
        {
            using var ms = new MemoryStream();
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                w.WritePropertyName("report"); w.WriteRawValue(ReportJson);
                w.WritePropertyName("parameters"); JsonValues.WriteObject(w, Parameters);
                w.WritePropertyName("data");
                w.WriteStartObject();
                foreach (var kv in Data) { w.WritePropertyName(kv.Key); JsonValues.WriteRows(w, kv.Value); }
                w.WriteEndObject();
                w.WritePropertyName("subreports");
                w.WriteStartObject();
                foreach (var kv in Subreports) { w.WritePropertyName(kv.Key); w.WriteRawValue(kv.Value); }
                w.WriteEndObject();
                w.WriteString("now", JsonValues.Iso(Now ?? DateTime.UtcNow));
                if (Tier != null) w.WriteString("tier", Tier);
                if (Grants.Count > 0) { w.WriteStartArray("grants"); foreach (var g in Grants) w.WriteStringValue(g); w.WriteEndArray(); }
                w.WriteEndObject();
            }
            return Encoding.UTF8.GetString(ms.ToArray());
        }
    }

    internal static class JsonValues
    {
        internal static string Iso(DateTime d)
        {
            // dates are UTC in the engine; Unspecified is treated as UTC (what most databases return for datetime columns)
            var u = d.Kind == DateTimeKind.Local ? d.ToUniversalTime() : d;
            return u.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", System.Globalization.CultureInfo.InvariantCulture);
        }

        internal static void WriteObject(Utf8JsonWriter w, IEnumerable<KeyValuePair<string, object?>> o)
        {
            w.WriteStartObject();
            foreach (var kv in o) { w.WritePropertyName(kv.Key); Write(w, kv.Value); }
            w.WriteEndObject();
        }

        internal static void WriteRows(Utf8JsonWriter w, IEnumerable<IDictionary<string, object?>> rows)
        {
            w.WriteStartArray();
            foreach (var r in rows) WriteObject(w, r);
            w.WriteEndArray();
        }

        internal static void Write(Utf8JsonWriter w, object? v)
        {
            switch (v)
            {
                case null: case DBNull: w.WriteNullValue(); break;
                case string s: w.WriteStringValue(s); break;
                case bool b: w.WriteBooleanValue(b); break;
                case byte x: w.WriteNumberValue(x); break;
                case sbyte x: w.WriteNumberValue(x); break;
                case short x: w.WriteNumberValue(x); break;
                case ushort x: w.WriteNumberValue(x); break;
                case int x: w.WriteNumberValue(x); break;
                case uint x: w.WriteNumberValue(x); break;
                case long x: w.WriteNumberValue(x); break;
                case ulong x: w.WriteNumberValue(x); break;
                case float x: if (float.IsNaN(x) || float.IsInfinity(x)) w.WriteNullValue(); else w.WriteNumberValue((double)x); break;
                case double x: if (double.IsNaN(x) || double.IsInfinity(x)) w.WriteNullValue(); else w.WriteNumberValue(x); break;
                case decimal x: w.WriteNumberValue(x); break;
                case DateTime x: w.WriteStringValue(Iso(x)); break;
                case DateTimeOffset x: w.WriteStringValue(Iso(x.UtcDateTime)); break;
                case Guid x: w.WriteStringValue(x.ToString()); break;
                case byte[] x: w.WriteStringValue(Convert.ToBase64String(x)); break;
                case IDictionary<string, object?> d: WriteObject(w, d); break;
                case IEnumerable e:
                    w.WriteStartArray();
                    foreach (var i in e) Write(w, i);
                    w.WriteEndArray();
                    break;
                default: w.WriteStringValue(Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture)); break;
            }
        }
    }
}
