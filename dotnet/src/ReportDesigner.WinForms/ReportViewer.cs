using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using ReportDesigner;

namespace ReportDesigner.WinForms
{
    /// <summary>Raised when rendering, printing or exporting fails; <see cref="Exception"/> is usually a <see cref="ReportException"/>.</summary>
    public sealed class ReportViewerErrorEventArgs : EventArgs
    {
        public ReportViewerErrorEventArgs(Exception exception) { Exception = exception; }
        public Exception Exception { get; }
    }

    /// <summary>
    /// A drop-in report viewer: toolbar (parameters, refresh, page navigation, zoom, print, export) over a
    /// <see cref="WebView2"/> that renders the same HTML every other host renders — so a report looks identical
    /// here, in a browser, or in an exported PDF. Needs the Edge WebView2 Runtime (preinstalled on Windows 10/11;
    /// otherwise https://developer.microsoft.com/microsoft-edge/webview2/).
    /// </summary>
    public sealed class ReportViewer : UserControl
    {
        private readonly WebView2 _webView = new WebView2 { Dock = DockStyle.Fill };
        private readonly ToolStrip _toolStrip = new ToolStrip { GripStyle = ToolStripGripStyle.Hidden };
        private readonly ToolStripButton _paramsButton = new ToolStripButton("Parameters…") { DisplayStyle = ToolStripItemDisplayStyle.Text };
        private readonly ToolStripButton _refreshButton = new ToolStripButton("Refresh") { DisplayStyle = ToolStripItemDisplayStyle.Text };
        private readonly ToolStripButton _firstPage = new ToolStripButton("⏮") { DisplayStyle = ToolStripItemDisplayStyle.Text, ToolTipText = "First page" };
        private readonly ToolStripButton _prevPage = new ToolStripButton("◀") { DisplayStyle = ToolStripItemDisplayStyle.Text, ToolTipText = "Previous page" };
        private readonly ToolStripTextBox _pageBox = new ToolStripTextBox { Size = new Size(36, 22), TextBoxTextAlign = HorizontalAlignment.Center };
        private readonly ToolStripLabel _pageOf = new ToolStripLabel("of 1");
        private readonly ToolStripButton _nextPage = new ToolStripButton("▶") { DisplayStyle = ToolStripItemDisplayStyle.Text, ToolTipText = "Next page" };
        private readonly ToolStripButton _lastPage = new ToolStripButton("⏭") { DisplayStyle = ToolStripItemDisplayStyle.Text, ToolTipText = "Last page" };
        private readonly ToolStripComboBox _zoomBox = new ToolStripComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Size = new Size(70, 22) };
        private readonly ToolStripButton _printButton = new ToolStripButton("Print") { DisplayStyle = ToolStripItemDisplayStyle.Text };
        private readonly ToolStripDropDownButton _exportButton = new ToolStripDropDownButton("Export") { DisplayStyle = ToolStripItemDisplayStyle.Text };
        private readonly ToolStripLabel _statusLabel = new ToolStripLabel("") { Alignment = ToolStripItemAlignment.Right, ForeColor = Color.Firebrick };

        private static readonly int[] ZoomPresets = { 50, 75, 100, 125, 150, 200 };

        private bool _coreReady;
        private TaskCompletionSource<bool>? _readyTcs;
        private ReportRequest? _request;
        private string? _tempHtmlPath;
        private int _pageCount = 1;
        private int _currentPage = 1;

        public ReportViewer()
        {
            Dock = DockStyle.Fill;
            BuildToolbar();
            Controls.Add(_webView);
            Controls.Add(_toolStrip);
            _webView.CoreWebView2InitializationCompleted += OnCoreInitialized;
            _ = _webView.EnsureCoreWebView2Async();
        }

        /// <summary>The engine used to render, print-preview and export. Must be set before <see cref="LoadAsync"/>.</summary>
        public ReportEngine? Engine { get; set; }

        /// <summary>Raised when a render, print or export call fails.</summary>
        public event EventHandler<ReportViewerErrorEventArgs>? RenderError;

        /// <summary>Total pages in the report currently shown (1 while nothing has been rendered yet).</summary>
        public int PageCount => _pageCount;

        /// <summary>The page currently scrolled to (1-based).</summary>
        public int CurrentPage => _currentPage;

        /// <summary>
        /// Renders <paramref name="request"/>. When the report declares <c>parameters</c> and
        /// <paramref name="promptForParameters"/> is true (the default), a dialog built from those parameter
        /// definitions is shown first; values the dialog's caller already put in <c>request.Parameters</c> are
        /// used as the dialog's starting values. Returns false if the user cancelled the dialog (nothing is
        /// rendered in that case).
        /// </summary>
        public async Task<bool> LoadAsync(ReportRequest request, bool promptForParameters = true)
        {
            if (request == null) throw new ArgumentNullException(nameof(request));
            if (Engine == null) throw new InvalidOperationException("Set " + nameof(Engine) + " before calling " + nameof(LoadAsync) + ".");
            var parameters = ParameterSchema.Parse(request.ReportJson);
            if (promptForParameters && parameters.Count > 0)
            {
                using var dialog = new ParameterPromptDialog(Engine, request, parameters);
                if (dialog.ShowDialog(this) != DialogResult.OK) return false;
                foreach (var kv in dialog.Result) request.Param(kv.Key, kv.Value);
            }
            _request = request;
            await RenderAsync().ConfigureAwait(true);
            return true;
        }

        /// <summary>Re-renders the request last given to <see cref="LoadAsync"/>, e.g. after changing parameters programmatically.</summary>
        public Task RefreshAsync() => RenderAsync();

        /// <summary>Opens the parameter dialog again (only meaningful after <see cref="LoadAsync"/>), then re-renders on OK.</summary>
        public async Task EditParametersAsync()
        {
            if (_request == null || Engine == null) return;
            var parameters = ParameterSchema.Parse(_request.ReportJson);
            if (parameters.Count == 0) return;
            using var dialog = new ParameterPromptDialog(Engine, _request, parameters);
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            foreach (var kv in dialog.Result) _request.Param(kv.Key, kv.Value);
            await RenderAsync().ConfigureAwait(true);
        }

        /// <summary>Scrolls to the given 1-based page, clamped to <c>1..PageCount</c>.</summary>
        public async Task GoToPageAsync(int page)
        {
            if (!_coreReady || _webView.CoreWebView2 == null) return;
            page = Math.Max(1, Math.Min(_pageCount, page));
            try
            {
                await _webView.CoreWebView2.ExecuteScriptAsync(
                    "(function(){var p=document.querySelector('.rdn-page[data-page=\"" + page + "\"]');if(p)p.scrollIntoView({block:'start'});})();")
                    .ConfigureAwait(true);
            }
            catch (Exception ex) { OnError(ex); return; }
            _currentPage = page;
            UpdatePageControls();
        }

        /// <summary>Zoom level, 1.0 = 100%. Setting it updates the toolbar's zoom picker too.</summary>
        public double Zoom
        {
            get => _coreReady ? _webView.ZoomFactor : 1.0;
            set
            {
                if (_coreReady) _webView.ZoomFactor = value;
                SelectZoomPreset(value);
            }
        }

        /// <summary>Opens the browser's print dialog for the currently rendered report.</summary>
        public Task PrintAsync()
        {
            if (!_coreReady || _webView.CoreWebView2 == null) return Task.CompletedTask;
            try { _webView.CoreWebView2.ShowPrintUI(); }
            catch (Exception ex) { OnError(ex); }
            return Task.CompletedTask;
        }

        /// <summary>
        /// Renders the current request to <paramref name="format"/> ("pdf", "xlsx", "docx" or "csv") and writes it
        /// to <paramref name="path"/>, or — when <paramref name="path"/> is null — prompts with a save dialog.
        /// Returns the path written to, or null if there is nothing to export or the user cancelled the dialog.
        /// </summary>
        public async Task<string?> ExportAsync(string format, string? path = null)
        {
            if (_request == null || Engine == null) return null;
            if (path == null)
            {
                var (filter, ext) = ExportFilter(format);
                using var sfd = new SaveFileDialog { Filter = filter, DefaultExt = ext, AddExtension = true, FileName = SuggestedFileName(ext) };
                if (sfd.ShowDialog(this) != DialogResult.OK) return null;
                path = sfd.FileName;
            }
            try
            {
                var request = _request;
                await Task.Run(() =>
                {
                    switch (format)
                    {
                        case "pdf": File.WriteAllBytes(path, Engine.RenderPdf(request)); break;
                        case "xlsx": File.WriteAllBytes(path, Engine.RenderXlsx(request)); break;
                        case "docx": File.WriteAllBytes(path, Engine.RenderDocx(request)); break;
                        // RenderCsv's string already starts with a U+FEFF byte-order-mark character, which
                        // Encoding.UTF8.GetBytes encodes as-is (it never adds its own preamble), so this produces
                        // a single correct BOM instead of the doubled one that a preamble-emitting encoding plus
                        // File.WriteAllText would write. Matches the byte-array style used by the other formats
                        // above and by examples/dotnet/Program.cs and examples/dotnet-vb/Program.vb.
                        case "csv": File.WriteAllBytes(path, Encoding.UTF8.GetBytes(Engine.RenderCsv(request))); break;
                        default: throw new ArgumentException("Unknown export format '" + format + "'.", nameof(format));
                    }
                }).ConfigureAwait(true);
                return path;
            }
            catch (Exception ex) { OnError(ex); return null; }
        }

        private static (string Filter, string Ext) ExportFilter(string format) => format switch
        {
            "pdf" => ("PDF files (*.pdf)|*.pdf", "pdf"),
            "xlsx" => ("Excel workbook (*.xlsx)|*.xlsx", "xlsx"),
            "docx" => ("Word document (*.docx)|*.docx", "docx"),
            "csv" => ("CSV files (*.csv)|*.csv", "csv"),
            _ => ("All files (*.*)|*.*", "dat"),
        };

        private string SuggestedFileName(string ext)
        {
            var name = "report";
            try
            {
                using var doc = JsonDocument.Parse(_request!.ReportJson);
                if (doc.RootElement.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String)
                    name = new string((n.GetString() ?? "report").Select(c => char.IsLetterOrDigit(c) || c == '-' || c == '_' ? c : '-').ToArray());
            }
            catch (JsonException) { /* keep default name */ }
            return name + "." + ext;
        }

        private async Task RenderAsync()
        {
            if (_request == null || Engine == null) return;
            _statusLabel.Text = "";
            string html;
            try { html = await Task.Run(() => Engine.RenderHtml(_request)).ConfigureAwait(true); }
            catch (Exception ex) { OnError(ex); return; }
            await EnsureReadyAsync().ConfigureAwait(true);
            NavigateHtml(html);
        }

        // NavigateToString has a documented size limit (historically ~2MB); larger reports go through a temp file instead.
        private const int InlineHtmlLimit = 1_500_000;

        private void NavigateHtml(string html)
        {
            var core = _webView.CoreWebView2;
            if (core == null) return;
            var oldTemp = _tempHtmlPath;
            _tempHtmlPath = null;
            if (html.Length <= InlineHtmlLimit)
            {
                core.NavigateToString(html);
            }
            else
            {
                var path = Path.Combine(Path.GetTempPath(), "rdnext-viewer-" + Guid.NewGuid().ToString("N") + ".html");
                File.WriteAllText(path, html, new UTF8Encoding(false));
                _tempHtmlPath = path;
                core.Navigate(new Uri(path).AbsoluteUri);
            }
            if (oldTemp != null)
            {
                try { File.Delete(oldTemp); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }

        private void OnCoreInitialized(object? sender, CoreWebView2InitializationCompletedEventArgs e)
        {
            if (!e.IsSuccess)
            {
                OnError(e.InitializationException ?? new InvalidOperationException("WebView2 failed to initialize."));
                _readyTcs?.TrySetResult(false);
                return;
            }
            _coreReady = true;
            _webView.CoreWebView2!.NavigationCompleted += OnNavigationCompleted;
            _readyTcs?.TrySetResult(true);
        }

        private Task EnsureReadyAsync()
        {
            if (_coreReady) return Task.CompletedTask;
            _readyTcs ??= new TaskCompletionSource<bool>();
            return _readyTcs.Task;
        }

        private async void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (!e.IsSuccess)
            {
                OnError(new InvalidOperationException("The report page failed to load (WebErrorStatus." + e.WebErrorStatus + ")."));
                return;
            }
            try
            {
                var countJson = await _webView.CoreWebView2.ExecuteScriptAsync("document.querySelectorAll('.rdn-page').length").ConfigureAwait(true);
                _pageCount = Math.Max(1, int.TryParse(countJson, out var n) ? n : 1);
            }
            catch (Exception) { _pageCount = 1; } // async void event handler: never let a transient script/COM failure escape unhandled
            _currentPage = 1;
            UpdatePageControls();
        }

        private void OnError(Exception ex)
        {
            _statusLabel.Text = ex.Message;
            RenderError?.Invoke(this, new ReportViewerErrorEventArgs(ex));
        }

        // every click handler below runs as "async void" (WinForms events demand that shape), so each one is
        // wrapped here: an exception that escapes an async void method cannot be caught by its caller at all and
        // crashes the application, so every path instead reports through RenderError, the same as a failed
        // LoadAsync/RefreshAsync/ExportAsync call made directly from host code.
        private async void Fire(Func<Task> action)
        {
            try { await action().ConfigureAwait(true); }
            catch (Exception ex) { OnError(ex); }
        }

        private void BuildToolbar()
        {
            _paramsButton.Click += (s, e) => Fire(EditParametersAsync);
            _refreshButton.Click += (s, e) => Fire(RefreshAsync);
            _firstPage.Click += (s, e) => Fire(() => GoToPageAsync(1));
            _prevPage.Click += (s, e) => Fire(() => GoToPageAsync(_currentPage - 1));
            _nextPage.Click += (s, e) => Fire(() => GoToPageAsync(_currentPage + 1));
            _lastPage.Click += (s, e) => Fire(() => GoToPageAsync(_pageCount));
            _pageBox.Text = "1";
            _pageBox.KeyDown += (s, e) =>
            {
                if (e.KeyCode != Keys.Enter) return;
                e.SuppressKeyPress = true;
                if (int.TryParse(_pageBox.Text, out var p)) Fire(() => GoToPageAsync(p));
                else _pageBox.Text = _currentPage.ToString();
            };
            foreach (var z in ZoomPresets) _zoomBox.Items.Add(z + "%");
            _zoomBox.SelectedIndex = Array.IndexOf(ZoomPresets, 100);
            _zoomBox.SelectedIndexChanged += (s, e) =>
            {
                if (_zoomBox.SelectedItem is string t && int.TryParse(t.TrimEnd('%'), out var pct)) Zoom = pct / 100.0;
            };
            _printButton.Click += (s, e) => Fire(PrintAsync);
            foreach (var (label, format) in new[] { ("PDF…", "pdf"), ("Excel (.xlsx)…", "xlsx"), ("Word (.docx)…", "docx"), ("CSV…", "csv") })
            {
                var item = new ToolStripMenuItem(label);
                item.Click += (s, e) => Fire(() => ExportAsync(format));
                _exportButton.DropDownItems.Add(item);
            }

            _toolStrip.Items.AddRange(new ToolStripItem[]
            {
                _paramsButton, _refreshButton, new ToolStripSeparator(),
                _firstPage, _prevPage, _pageBox, _pageOf, _nextPage, _lastPage, new ToolStripSeparator(),
                new ToolStripLabel("Zoom"), _zoomBox, new ToolStripSeparator(),
                _printButton, _exportButton, _statusLabel,
            });
            UpdatePageControls();
        }

        private void SelectZoomPreset(double zoom)
        {
            var pct = (int)Math.Round(zoom * 100);
            var idx = Array.IndexOf(ZoomPresets, pct);
            _zoomBox.SelectedIndex = idx >= 0 ? idx : -1;
        }

        private void UpdatePageControls()
        {
            _pageBox.Text = _currentPage.ToString();
            _pageOf.Text = "of " + _pageCount;
            _firstPage.Enabled = _prevPage.Enabled = _currentPage > 1;
            _nextPage.Enabled = _lastPage.Enabled = _currentPage < _pageCount;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _webView.Dispose();
                if (_tempHtmlPath != null) { try { File.Delete(_tempHtmlPath); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>Parses a report's <c>parameters</c> array for the prompt dialog, and converts values between JSON and CLR types.</summary>
    internal static class ParameterSchema
    {
        public static List<ParameterInfo> Parse(string reportJson)
        {
            var result = new List<ParameterInfo>();
            using var doc = JsonDocument.Parse(reportJson);
            if (!doc.RootElement.TryGetProperty("parameters", out var arr) || arr.ValueKind != JsonValueKind.Array) return result;
            foreach (var el in arr.EnumerateArray())
            {
                var info = new ParameterInfo
                {
                    Name = el.GetProperty("name").GetString() ?? "",
                    Type = el.TryGetProperty("type", out var t) ? (t.GetString() ?? "string") : "string",
                    Prompt = el.TryGetProperty("prompt", out var p) ? p.GetString() : null,
                    Required = el.TryGetProperty("required", out var r) && r.ValueKind == JsonValueKind.True,
                    MultiValue = el.TryGetProperty("multiValue", out var mv) && mv.ValueKind == JsonValueKind.True,
                    AllowRange = el.TryGetProperty("allowRange", out var ar) && ar.ValueKind == JsonValueKind.True,
                    DefaultValue = el.TryGetProperty("defaultValue", out var dv) ? ToClr(dv) : null,
                };
                if (el.TryGetProperty("values", out var values) && values.ValueKind == JsonValueKind.Array)
                {
                    info.Values = values.EnumerateArray()
                        .Select(v => (Label: v.GetProperty("label").GetString() ?? "", Value: ToClr(v.GetProperty("value"))))
                        .ToList();
                }
                if (el.TryGetProperty("dynamicValues", out var dynv) && dynv.ValueKind == JsonValueKind.Object)
                {
                    info.DynamicValues = new DynamicValuesInfo
                    {
                        Source = dynv.TryGetProperty("source", out var s) ? (s.GetString() ?? "") : "",
                        LabelField = dynv.TryGetProperty("labelField", out var lf) ? (lf.GetString() ?? "") : "",
                        ValueField = dynv.TryGetProperty("valueField", out var vf) ? (vf.GetString() ?? "") : "",
                        DependsOn = dynv.TryGetProperty("dependsOn", out var dep) && dep.ValueKind == JsonValueKind.Array
                            ? dep.EnumerateArray().Select(d => d.GetString() ?? "").ToList()
                            : new List<string>(),
                    };
                }
                result.Add(info);
            }
            return result;
        }

        public static object? ToClr(JsonElement el)
        {
            switch (el.ValueKind)
            {
                case JsonValueKind.Null:
                case JsonValueKind.Undefined: return null;
                case JsonValueKind.String: return el.GetString();
                case JsonValueKind.True: return true;
                case JsonValueKind.False: return false;
                case JsonValueKind.Number: return el.TryGetInt64(out var l) ? (object)l : el.GetDouble();
                case JsonValueKind.Array: return el.EnumerateArray().Select(ToClr).ToList();
                case JsonValueKind.Object:
                    var d = new Dictionary<string, object?>();
                    foreach (var prop in el.EnumerateObject()) d[prop.Name] = ToClr(prop.Value);
                    return d;
                default: return null;
            }
        }
    }

    /// <summary>One <c>report.parameters[]</c> entry, parsed for the prompt dialog.</summary>
    internal sealed class ParameterInfo
    {
        public string Name = "";
        public string Type = "string";
        public string? Prompt;
        public bool Required;
        public bool MultiValue;
        public bool AllowRange;
        public object? DefaultValue;
        public List<(string Label, object? Value)>? Values;
        public DynamicValuesInfo? DynamicValues;
    }

    internal sealed class DynamicValuesInfo
    {
        public string Source = "";
        public string LabelField = "";
        public string ValueField = "";
        public List<string> DependsOn = new();
        public IEnumerable<string> ParentNames() => DependsOn.Select(d => d.Split('=')[0]);
    }
}
