using System;
using System.Collections.Generic;
using System.Text;

namespace ReportDesigner
{
    /// <summary>Thrown when the engine rejects a request (bad report, missing data, licence, data source failure).</summary>
    public sealed class ReportException : Exception
    {
        public ReportException(string message) : base(message) { }
    }

    /// <summary>
    /// The report engine. Create one per process (or per tenant, if fonts differ), reuse it, dispose at shutdown.
    /// Rendering is thread-safe; call <see cref="AddFont"/> before rendering starts.
    /// </summary>
    public sealed class ReportEngine : IDisposable
    {
        private IntPtr _handle;

        public ReportEngine()
        {
            if (Native.rd_abi_version() != Native.AbiVersion)
                throw new InvalidOperationException("rdnext native library ABI " + Native.rd_abi_version() + " does not match this assembly (expects " + Native.AbiVersion + ").");
            _handle = Native.rd_engine_new();
        }

        /// <summary>Supplies rows for <c>sql</c> data sources. Defaults to <see cref="DbDataSourceProvider"/>; register connections on it.</summary>
        public IDataSourceProvider DataSources { get; set; } = new DbDataSourceProvider();

        /// <summary>Convenience: the default ADO.NET provider (throws if you replaced <see cref="DataSources"/> with another type).</summary>
        public DbDataSourceProvider Connections => (DbDataSourceProvider)DataSources;

        public static string NativeVersion => Native.ReadZ(Native.rd_version());

        /// <summary>Register a TrueType/OpenType font so text in its family (and scripts only it covers, e.g. Bengali) is embedded in PDFs.</summary>
        public void AddFont(byte[] fontBytes, string? family = null)
        {
            if (fontBytes == null) throw new ArgumentNullException(nameof(fontBytes));
            var rc = Native.rd_add_font(Handle, fontBytes, (UIntPtr)fontBytes.Length, family == null ? null : Native.Utf8Z(family), out var buf);
            Check(rc, ref buf);
        }

        public string RenderHtml(ReportRequest request) => RenderHtml(request.ToJson());
        public byte[] RenderPdf(ReportRequest request) => RenderPdf(request.ToJson());
        /// <summary>Excel workbook (.xlsx) bytes.</summary>
        public byte[] RenderXlsx(ReportRequest request) => RenderXlsx(request.ToJson());
        /// <summary>Word document (.docx) bytes.</summary>
        public byte[] RenderDocx(ReportRequest request) => RenderDocx(request.ToJson());
        /// <summary>ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer unchanged).</summary>
        public byte[] RenderEscpos(ReportRequest request) => RenderEscpos(request.ToJson());
        /// <summary>Zebra ZPL II bytes for a label printer (one ^XA...^XZ block per page).</summary>
        public byte[] RenderZpl(ReportRequest request) => RenderZpl(request.ToJson());
        /// <summary>Eltron/Zebra EPL2 bytes for a label printer (one N...P1 block per page).</summary>
        public byte[] RenderEpl(ReportRequest request) => RenderEpl(request.ToJson());
        /// <summary>CSV text (UTF-8, starts with a byte-order mark; numbers raw, dates ISO-8601).</summary>
        public string RenderCsv(ReportRequest request) => RenderCsv(request.ToJson());

        /// <summary>Render from a raw request document (see docs: report, parameters, data, subreports, now, tier).</summary>
        public string RenderHtml(string requestJson) => Encoding.UTF8.GetString(Render(requestJson, 0));
        public byte[] RenderPdf(string requestJson) => Render(requestJson, 1);
        public byte[] RenderXlsx(string requestJson) => Render(requestJson, 2);
        public byte[] RenderDocx(string requestJson) => Render(requestJson, 3);
        public byte[] RenderEscpos(string requestJson) => Render(requestJson, 5);
        public byte[] RenderZpl(string requestJson) => Render(requestJson, 7);
        public byte[] RenderEpl(string requestJson) => Render(requestJson, 8);
        /// <summary>The value list of a query-backed or cascading parameter as JSON (<c>[{"label":..,"value":..}]</c>); the request names it in <c>"parameter"</c> and <c>"parameters"</c> holds the values chosen so far.</summary>
        public string ParameterOptions(string requestJson) => Encoding.UTF8.GetString(Render(requestJson, 6));
        public string RenderCsv(string requestJson) => Encoding.UTF8.GetString(Render(requestJson, 4));

        /// <summary>JSON: which features a report uses and which need a higher tier than <paramref name="tier"/> ("community" by default).</summary>
        public static string FeaturesUsed(string reportJson, string? tier = null)
        {
            var rc = Native.rd_features_used(Native.Utf8Z(reportJson), tier == null ? null : Native.Utf8Z(tier), out var buf);
            var bytes = Native.Take(ref buf);
            if (rc != 0) throw new ReportException(Encoding.UTF8.GetString(bytes));
            return Encoding.UTF8.GetString(bytes);
        }

        private byte[] Render(string requestJson, int format)
        {
            if (requestJson == null) throw new ArgumentNullException(nameof(requestJson));
            var provider = DataSources;
            RdDataCallback cb = (user, ds, pars, sink) => DataCallbacks.Handle(provider, ds, pars, sink);
            var rc = Native.rd_render(Handle, Native.Utf8Z(requestJson), format, cb, IntPtr.Zero, out var buf);
            GC.KeepAlive(cb); // the delegate must outlive the native call
            var bytes = Native.Take(ref buf);
            if (rc != 0) throw new ReportException(Encoding.UTF8.GetString(bytes));
            return bytes;
        }

        private static void Check(int rc, ref RdBuffer buf)
        {
            var bytes = Native.Take(ref buf);
            if (rc != 0) throw new ReportException(Encoding.UTF8.GetString(bytes));
        }

        private IntPtr Handle => _handle != IntPtr.Zero ? _handle : throw new ObjectDisposedException(nameof(ReportEngine));

        public void Dispose()
        {
            var h = _handle;
            _handle = IntPtr.Zero;
            if (h != IntPtr.Zero) Native.rd_engine_free(h);
            GC.SuppressFinalize(this);
        }

        ~ReportEngine() { if (_handle != IntPtr.Zero) Native.rd_engine_free(_handle); }
    }
}
