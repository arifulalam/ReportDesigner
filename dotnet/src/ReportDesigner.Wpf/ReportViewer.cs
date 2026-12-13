using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using ReportDesigner;

namespace ReportDesigner.Wpf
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
    /// otherwise https://developer.microsoft.com/microsoft-edge/webview2/). Call <see cref="Dispose"/> when done
    /// with it (also done automatically on <c>Unloaded</c>), since WPF does not dispose controls on its own.
    /// </summary>
    public sealed class ReportViewer : UserControl, IDisposable
    {
        private readonly WebView2 _webView = new WebView2();
        private readonly ToolBar _toolBar = new ToolBar();
        private readonly Button _paramsButton = new Button { Content = "Parameters…" };
        private readonly Button _refreshButton = new Button { Content = "Refresh" };
        private readonly Button _firstPage = new Button { Content = "⏮", ToolTip = "First page" };
        private readonly Button _prevPage = new Button { Content = "◀", ToolTip = "Previous page" };
        private readonly TextBox _pageBox = new TextBox { Width = 36, TextAlignment = TextAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center };
        private readonly TextBlock _pageOf = new TextBlock { Text = "of 1", VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(4, 0, 4, 0) };
        private readonly Button _nextPage = new Button { Content = "▶", ToolTip = "Next page" };
        private readonly Button _lastPage = new Button { Content = "⏭", ToolTip = "Last page" };
        private readonly ComboBox _zoomBox = new ComboBox { Width = 70 };
        private readonly Button _printButton = new Button { Content = "Print" };
        private readonly Button _exportButton = new Button { Content = "Export ▾" };
        private readonly ContextMenu _exportMenu = new ContextMenu();
        private readonly TextBlock _statusLabel = new TextBlock { Foreground = Brushes.Firebrick, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(10, 0, 0, 0) };

        private static readonly int[] ZoomPresets = { 50, 75, 100, 125, 150, 200 };

        private bool _coreReady;
        private TaskCompletionSource<bool>? _readyTcs;
        private ReportRequest? _request;
        private string? _tempHtmlPath;
        private int _pageCount = 1;
        private int _currentPage = 1;

        public ReportViewer()
        {
            BuildToolbar();
            var root = new DockPanel();
            DockPanel.SetDock(_toolBar, Dock.Top);
            root.Children.Add(_toolBar);
            root.Children.Add(_webView); // last child: fills the remaining space (DockPanel.LastChildFill)
            Content = root;
            Unloaded += (s, e) => Dispose();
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
        /// <paramref name="promptForParameters"/> is true (the default), a window built from those parameter
        /// definitions is shown first; values the caller already put in <c>request.Parameters</c> are used as
        /// the window's starting values. Returns false if the user cancelled the window (nothing is rendered
        /// in that case).
        /// </summary>
        public async Task<bool> LoadAsync(ReportRequest request, bool promptForParameters = true)
        {
            if (request == null) throw new ArgumentNullException(nameof(request));
            if (Engine == null) throw new InvalidOperationException("Set " + nameof(Engine) + " before calling " + nameof(LoadAsync) + ".");
            var parameters = ParameterSchema.Parse(request.ReportJson);
            if (promptForParameters && parameters.Count > 0)
            {
                var dialog = new ParameterPromptWindow(Engine, request, parameters) { Owner = Window.GetWindow(this) };
                if (dialog.ShowDialog() != true) return false;
                foreach (var kv in dialog.Result) request.Param(kv.Key, kv.Value);
            }
            _request = request;
            await RenderAsync().ConfigureAwait(true);
            return true;
        }

        /// <summary>Re-renders the request last given to <see cref="LoadAsync"/>, e.g. after changing parameters programmatically.</summary>
        public Task RefreshAsync() => RenderAsync();

        /// <summary>Opens the parameter window again (only meaningful after <see cref="LoadAsync"/>), then re-renders on OK.</summary>
        public async Task EditParametersAsync()
        {
            if (_request == null || Engine == null) return;
            var parameters = ParameterSchema.Parse(_request.ReportJson);
            if (parameters.Count == 0) return;
            var dialog = new ParameterPromptWindow(Engine, _request, parameters) { Owner = Window.GetWindow(this) };
            if (dialog.ShowDialog() != true) return;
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
                var sfd = new Microsoft.Win32.SaveFileDialog { Filter = filter, DefaultExt = ext, AddExtension = true, FileName = SuggestedFileName(ext) };
                if (sfd.ShowDialog(Window.GetWindow(this)) != true) return null;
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
                        // a single correct BOM. Matches the byte-array style used by the other formats above and
                        // by ReportDesigner.WinForms, examples/dotnet/Program.cs and examples/dotnet-vb/Program.vb.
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

        // every click handler below runs as "async void" (WPF events demand that shape), so each one is wrapped
        // here: an exception that escapes an async void method cannot be caught by its caller at all and crashes
        // the application, so every path instead reports through RenderError, the same as a failed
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
            _pageBox.PreviewKeyDown += (s, e) =>
            {
                if (e.Key != Key.Enter) return;
                e.Handled = true;
                if (int.TryParse(_pageBox.Text, out var p)) Fire(() => GoToPageAsync(p));
                else _pageBox.Text = _currentPage.ToString();
            };
            foreach (var z in ZoomPresets) _zoomBox.Items.Add(z + "%");
            _zoomBox.SelectedIndex = Array.IndexOf(ZoomPresets, 100);
            _zoomBox.SelectionChanged += (s, e) =>
            {
                if (_zoomBox.SelectedItem is string t && int.TryParse(t.TrimEnd('%'), out var pct)) Zoom = pct / 100.0;
            };
            _printButton.Click += (s, e) => Fire(PrintAsync);
            foreach (var (label, format) in new[] { ("PDF…", "pdf"), ("Excel (.xlsx)…", "xlsx"), ("Word (.docx)…", "docx"), ("CSV…", "csv") })
            {
                var item = new MenuItem { Header = label };
                item.Click += (s, e) => Fire(() => ExportAsync(format));
                _exportMenu.Items.Add(item);
            }
            _exportButton.Click += (s, e) => { _exportMenu.PlacementTarget = _exportButton; _exportMenu.IsOpen = true; };

            foreach (var item in new object[]
            {
                _paramsButton, _refreshButton, new Separator(),
                _firstPage, _prevPage, _pageBox, _pageOf, _nextPage, _lastPage, new Separator(),
                new TextBlock { Text = "Zoom", VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 4, 0) }, _zoomBox, new Separator(),
                _printButton, _exportButton, _statusLabel,
            })
            {
                _toolBar.Items.Add(item);
            }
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
            _firstPage.IsEnabled = _prevPage.IsEnabled = _currentPage > 1;
            _nextPage.IsEnabled = _lastPage.IsEnabled = _currentPage < _pageCount;
        }

        /// <summary>Releases the underlying WebView2 and any temporary HTML file. Called automatically on <c>Unloaded</c>.</summary>
        public void Dispose()
        {
            _webView.Dispose();
            if (_tempHtmlPath != null)
            {
                try { File.Delete(_tempHtmlPath); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                _tempHtmlPath = null;
            }
        }
    }

    /// <summary>Parses a report's <c>parameters</c> array for the prompt window, and converts values between JSON and CLR types.</summary>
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

    /// <summary>One <c>report.parameters[]</c> entry, parsed for the prompt window.</summary>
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
