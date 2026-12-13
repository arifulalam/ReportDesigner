using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using ReportDesigner;

namespace ReportDesigner.Wpf
{
    /// <summary>
    /// A window built on the fly from a report's <c>parameters</c> schema: one labeled input per parameter
    /// (text box, number/date picker(s), checkbox, or a combo/checkbox list for a static or query-backed
    /// value list), with cascading query-backed lists refreshed as their parent parameters change. Shown
    /// automatically by <see cref="ReportViewer.LoadAsync"/> and <see cref="ReportViewer.EditParametersAsync"/>;
    /// its own constructor is internal, so it is always reached through those two methods.
    /// </summary>
    public sealed class ParameterPromptWindow : Window
    {
        private readonly ReportEngine _engine;
        private readonly ReportRequest _baseRequest;
        private readonly List<ParamRow> _rows = new();

        /// <summary>The chosen values, keyed by parameter name, once the window closes with <see cref="Window.DialogResult"/> true.</summary>
        public IDictionary<string, object?> Result { get; } = new Dictionary<string, object?>();

        internal ParameterPromptWindow(ReportEngine engine, ReportRequest baseRequest, IReadOnlyList<ParameterInfo> parameters)
        {
            _engine = engine;
            _baseRequest = baseRequest;
            Title = "Report Parameters";
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.CenterOwner;
            ShowInTaskbar = false;
            SizeToContent = SizeToContent.Manual;
            Width = 460;
            Height = Math.Min(560, 150 + parameters.Count * 46);
            BuildLayout(parameters);
        }

        // One native-control change notification point per row: WireChange registers callbacks here, and every
        // input control this row owns invokes NotifyChanged when the user edits it (including checkboxes
        // recreated on every ApplyOptions call for a checkbox-list row), so cascading refreshes don't need to
        // know which kind of control a parent row actually uses.
        private sealed class ParamRow
        {
            public ParameterInfo Info = null!;
            public CheckBox? Bool;
            public DatePicker? DateFrom;
            public DatePicker? DateTo;
            public TextBox? TimeFrom; // "HH:mm", only for a single (non-range) "datetime" parameter
            public NumericTextBox? NumFrom;
            public NumericTextBox? NumTo;
            public ComboBox? Combo;
            public StackPanel? CheckListPanel;
            public TextBox? Text;
            public object? PendingSelect;
            public readonly List<Action> ChangeActions = new();
            public void NotifyChanged() { foreach (var a in ChangeActions) a(); }
        }

        private sealed class OptionItem
        {
            public string Label = "";
            public object? Value;
            public override string ToString() => Label;
        }

        private void BuildLayout(IReadOnlyList<ParameterInfo> parameters)
        {
            var grid = new Grid { Margin = new Thickness(12) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            foreach (var info in parameters)
            {
                var row = new ParamRow { Info = info };
                var initial = _baseRequest.Parameters.TryGetValue(info.Name, out var v) ? v : info.DefaultValue;
                var input = BuildInputControl(row, initial);
                var label = new TextBlock
                {
                    Text = (info.Prompt ?? info.Name) + (info.Required ? " *" : ""),
                    Margin = new Thickness(0, 7, 8, 3),
                    VerticalAlignment = VerticalAlignment.Top,
                };
                grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                var r = grid.RowDefinitions.Count - 1;
                Grid.SetRow(label, r); Grid.SetColumn(label, 0);
                Grid.SetRow(input, r); Grid.SetColumn(input, 1);
                grid.Children.Add(label);
                grid.Children.Add(input);
                _rows.Add(row);
            }

            // cascading query-backed lists: refresh a dynamic-values row whenever one of its parent rows changes
            foreach (var row in _rows.Where(r => r.Info.DynamicValues != null))
            {
                var parents = new HashSet<string>(row.Info.DynamicValues!.ParentNames());
                foreach (var parentRow in _rows.Where(r => parents.Contains(r.Info.Name)))
                    parentRow.ChangeActions.Add(() => _ = RefreshDynamicOptionsAsync(row));
                _ = RefreshDynamicOptionsAsync(row);
            }

            var ok = new Button { Content = "OK", MinWidth = 75, Margin = new Thickness(4, 0, 0, 0), IsDefault = true };
            ok.Click += OnOk;
            var cancel = new Button { Content = "Cancel", MinWidth = 75, Margin = new Thickness(4, 0, 0, 0), IsCancel = true };
            var buttons = new StackPanel
            {
                Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(8),
            };
            buttons.Children.Add(ok);
            buttons.Children.Add(cancel);

            var root = new DockPanel();
            DockPanel.SetDock(buttons, Dock.Bottom);
            root.Children.Add(buttons);
            var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = grid };
            root.Children.Add(scroll); // last child: fills the remaining space
            Content = root;
        }

        private FrameworkElement BuildInputControl(ParamRow row, object? initial)
        {
            var info = row.Info;
            if (info.Type == "boolean")
            {
                row.Bool = new CheckBox { IsChecked = initial is bool b && b, VerticalAlignment = VerticalAlignment.Center };
                row.Bool.Click += (s, e) => row.NotifyChanged();
                return row.Bool;
            }
            if (info.AllowRange && (info.Type == "date" || info.Type == "datetime"))
            {
                var (min, max) = RangeOf(initial);
                row.DateFrom = NewDatePicker(min);
                row.DateTo = NewDatePicker(max);
                row.DateFrom.SelectedDateChanged += (s, e) => row.NotifyChanged();
                row.DateTo.SelectedDateChanged += (s, e) => row.NotifyChanged();
                return Pair(row.DateFrom, row.DateTo, " to ");
            }
            if (info.AllowRange)
            {
                var (min, max) = RangeOf(initial);
                row.NumFrom = NumericBox(info.Type, min);
                row.NumTo = NumericBox(info.Type, max);
                row.NumFrom.ValueChanged += (s, e) => row.NotifyChanged();
                row.NumTo.ValueChanged += (s, e) => row.NotifyChanged();
                return Pair(row.NumFrom, row.NumTo, " to ");
            }
            if (info.Type == "date" || info.Type == "datetime")
            {
                row.DateFrom = NewDatePicker(initial);
                row.DateFrom.SelectedDateChanged += (s, e) => row.NotifyChanged();
                if (info.Type == "datetime")
                {
                    row.TimeFrom = new TextBox { Width = 56, Text = TryDate(initial, out var dti) ? dti.ToString("HH:mm", CultureInfo.InvariantCulture) : "00:00" };
                    row.TimeFrom.TextChanged += (s, e) => row.NotifyChanged();
                    return Pair(row.DateFrom, row.TimeFrom, " ");
                }
                return row.DateFrom;
            }
            if (info.Type == "number" || info.Type == "currency")
            {
                row.NumFrom = NumericBox(info.Type, initial);
                row.NumFrom.ValueChanged += (s, e) => row.NotifyChanged();
                return row.NumFrom;
            }
            if (info.MultiValue && (info.Values != null || info.DynamicValues != null))
            {
                row.CheckListPanel = new StackPanel { Orientation = Orientation.Vertical };
                var scroller = new ScrollViewer
                {
                    Content = row.CheckListPanel, Width = 260, Height = 76, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                };
                if (info.Values != null) ApplyOptions(row, info.Values, initial);
                return scroller;
            }
            if (info.Values != null || info.DynamicValues != null)
            {
                row.Combo = new ComboBox { Width = 200 };
                row.Combo.SelectionChanged += (s, e) => row.NotifyChanged();
                if (info.Values != null) ApplyOptions(row, info.Values, initial);
                return row.Combo;
            }
            row.Text = new TextBox { Width = 220, Text = initial?.ToString() ?? "" };
            row.Text.TextChanged += (s, e) => row.NotifyChanged();
            return row.Text;
        }

        private static DatePicker NewDatePicker(object? initial) =>
            new DatePicker { SelectedDate = TryDate(initial, out var d) ? d : DateTime.Today, Width = 112 };

        private static bool TryDate(object? value, out DateTime result)
        {
            switch (value)
            {
                case DateTime dt: result = dt; return true;
                case string s when DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind | DateTimeStyles.AdjustToUniversal, out var parsed):
                    result = parsed; return true;
                default: result = default; return false;
            }
        }

        private static (object? Min, object? Max) RangeOf(object? initial) =>
            initial is IDictionary<string, object?> d ? (d.TryGetValue("min", out var mn) ? mn : null, d.TryGetValue("max", out var mx) ? mx : null) : (null, null);

        // WPF has no built-in NumericUpDown (unlike WinForms), so range/number/currency parameters use this
        // plain, digit-and-decimal-only validated TextBox instead of a spinner control.
        private static NumericTextBox NumericBox(string type, object? initial) => new NumericTextBox
        {
            Width = 110,
            Value = initial switch { double dd => dd, long ll => ll, int ii => ii, decimal de => (double)de, _ => 0 },
        };

        private static FrameworkElement Pair(FrameworkElement from, FrameworkElement to, string separator)
        {
            var panel = new StackPanel { Orientation = Orientation.Horizontal };
            panel.Children.Add(from);
            panel.Children.Add(new TextBlock { Text = separator, Margin = new Thickness(4, 4, 4, 0) });
            panel.Children.Add(to);
            return panel;
        }

        private async Task RefreshDynamicOptionsAsync(ParamRow row)
        {
            var info = row.Info.DynamicValues!;
            var parentNames = info.ParentNames().ToList();
            var current = new Dictionary<string, object?>();
            foreach (var r in _rows) current[r.Info.Name] = ReadValue(r);
            if (parentNames.Any(pn => IsEmpty(current.TryGetValue(pn, out var pv) ? pv : null)))
            {
                ApplyOptions(row, new List<(string, object?)>(), null);
                return;
            }
            List<(string Label, object? Value)> options;
            try
            {
                var requestJson = BuildOptionsRequestJson(row.Info.Name, current);
                var json = await Task.Run(() => _engine.ParameterOptions(requestJson)).ConfigureAwait(true);
                options = ParseOptions(json);
            }
            catch (ReportException) { options = new List<(string, object?)>(); }
            ApplyOptions(row, options, row.PendingSelect);
        }

        private string BuildOptionsRequestJson(string parameterName, IDictionary<string, object?> currentValues)
        {
            var req = new ReportRequest(_baseRequest.ReportJson) { Now = _baseRequest.Now, Tier = _baseRequest.Tier };
            foreach (var kv in _baseRequest.Data) req.Data[kv.Key] = kv.Value;
            foreach (var kv in _baseRequest.Subreports) req.Subreport(kv.Key, kv.Value);
            foreach (var g in _baseRequest.Grants) req.Grants.Add(g);
            foreach (var kv in currentValues) req.Param(kv.Key, kv.Value);
            using var doc = JsonDocument.Parse(req.ToJson());
            using var ms = new MemoryStream();
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                w.WriteString("parameter", parameterName);
                foreach (var prop in doc.RootElement.EnumerateObject()) { w.WritePropertyName(prop.Name); prop.Value.WriteTo(w); }
                w.WriteEndObject();
            }
            return System.Text.Encoding.UTF8.GetString(ms.ToArray());
        }

        private static List<(string Label, object? Value)> ParseOptions(string json)
        {
            using var doc = JsonDocument.Parse(json);
            var list = new List<(string, object?)>();
            foreach (var el in doc.RootElement.EnumerateArray())
                list.Add((el.GetProperty("label").GetString() ?? "", ParameterSchema.ToClr(el.GetProperty("value"))));
            return list;
        }

        private static void ApplyOptions(ParamRow row, IReadOnlyList<(string Label, object? Value)> options, object? select)
        {
            if (row.Combo != null)
            {
                row.Combo.Items.Clear();
                foreach (var o in options) row.Combo.Items.Add(new OptionItem { Label = o.Label, Value = o.Value });
                SelectMatching(row.Combo, select);
            }
            if (row.CheckListPanel != null)
            {
                row.CheckListPanel.Children.Clear();
                var selected = select as IEnumerable<object?>;
                foreach (var o in options)
                {
                    var item = new OptionItem { Label = o.Label, Value = o.Value };
                    var isChecked = selected != null && selected.Any(v => Equals(v, o.Value));
                    var cb = new CheckBox { Content = item.Label, Tag = item, IsChecked = isChecked, Margin = new Thickness(2) };
                    cb.Click += (s, e) => row.NotifyChanged();
                    row.CheckListPanel.Children.Add(cb);
                }
            }
        }

        private static void SelectMatching(ComboBox combo, object? value)
        {
            if (value == null) { combo.SelectedIndex = combo.Items.Count > 0 ? 0 : -1; return; }
            for (var i = 0; i < combo.Items.Count; i++)
                if (combo.Items[i] is OptionItem oi && Equals(oi.Value, value)) { combo.SelectedIndex = i; return; }
            combo.SelectedIndex = combo.Items.Count > 0 ? 0 : -1;
        }

        private static object? ReadValue(ParamRow row)
        {
            var info = row.Info;
            if (info.Type == "boolean") return row.Bool!.IsChecked == true;
            if (info.AllowRange && row.DateFrom != null && row.DateTo != null)
                return new Dictionary<string, object?> { ["min"] = row.DateFrom.SelectedDate ?? DateTime.Today, ["max"] = row.DateTo.SelectedDate ?? DateTime.Today };
            if (info.AllowRange && row.NumFrom != null && row.NumTo != null)
                return new Dictionary<string, object?> { ["min"] = row.NumFrom.Value, ["max"] = row.NumTo.Value };
            if (info.MultiValue && row.CheckListPanel != null)
                return row.CheckListPanel.Children.OfType<CheckBox>().Where(c => c.IsChecked == true).Select(c => (c.Tag as OptionItem)?.Value).ToList();
            if (row.DateFrom != null)
            {
                var date = row.DateFrom.SelectedDate ?? DateTime.Today;
                if (row.TimeFrom != null && TimeSpan.TryParse(row.TimeFrom.Text, CultureInfo.InvariantCulture, out var t)) date = date.Date + t;
                return date;
            }
            if (row.NumFrom != null) return row.NumFrom.Value;
            if (row.Combo != null) return row.Combo.SelectedItem is OptionItem oi2 ? oi2.Value : null;
            return row.Text?.Text;
        }

        private static bool IsEmpty(object? value) => value switch
        {
            null => true,
            string s => s.Length == 0,
            System.Collections.ICollection c => c.Count == 0,
            _ => false,
        };

        private void OnOk(object? sender, RoutedEventArgs e)
        {
            foreach (var row in _rows)
            {
                row.PendingSelect = ReadValue(row);
                if (row.Info.Required && IsEmpty(row.PendingSelect))
                {
                    MessageBox.Show(this, (row.Info.Prompt ?? row.Info.Name) + " is required.", "Report Parameters", MessageBoxButton.OK, MessageBoxImage.Warning);
                    return;
                }
            }
            foreach (var row in _rows) Result[row.Info.Name] = row.PendingSelect;
            DialogResult = true;
            Close();
        }
    }

    /// <summary>A plain, digit-and-decimal-only validated text box, standing in for WPF's lack of a NumericUpDown.</summary>
    internal sealed class NumericTextBox : TextBox
    {
        public event EventHandler? ValueChanged;

        public double Value
        {
            get => double.TryParse(Text, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v : 0;
            set => Text = value.ToString("0.##", CultureInfo.InvariantCulture);
        }

        public NumericTextBox()
        {
            PreviewTextInput += (s, e) => e.Handled = !IsValidPartialNumber(PreviewResult(e.Text));
            TextChanged += (s, e) => ValueChanged?.Invoke(this, EventArgs.Empty);
            DataObject.AddPastingHandler(this, OnPaste);
        }

        private string PreviewResult(string inserted) =>
            Text.Substring(0, SelectionStart) + inserted + Text.Substring(SelectionStart + SelectionLength);

        private static bool IsValidPartialNumber(string s) => s.Length == 0 || Regex.IsMatch(s, @"^-?\d*\.?\d*$");

        private void OnPaste(object sender, DataObjectPastingEventArgs e)
        {
            if (e.DataObject.GetDataPresent(typeof(string)) && e.DataObject.GetData(typeof(string)) is string text && IsValidPartialNumber(PreviewResult(text))) return;
            e.CancelCommand();
        }
    }
}
