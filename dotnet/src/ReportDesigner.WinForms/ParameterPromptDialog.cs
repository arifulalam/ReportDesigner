using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using ReportDesigner;

namespace ReportDesigner.WinForms
{
    /// <summary>
    /// A form built on the fly from a report's <c>parameters</c> schema: one labeled input per parameter
    /// (text box, number/date picker(s), checkbox, or a combo/checked-list box for a static or query-backed
    /// value list), with cascading query-backed lists refreshed as their parent parameters change. Shown
    /// automatically by <see cref="ReportViewer.LoadAsync"/> and <see cref="ReportViewer.EditParametersAsync"/>;
    /// its own constructor is internal, so it is always reached through those two methods.
    /// </summary>
    public sealed class ParameterPromptDialog : Form
    {
        private readonly ReportEngine _engine;
        private readonly ReportRequest _baseRequest;
        private readonly List<ParamRow> _rows = new();

        /// <summary>The chosen values, keyed by parameter name, once the dialog returns <see cref="DialogResult.OK"/>.</summary>
        public IDictionary<string, object?> Result { get; } = new Dictionary<string, object?>();

        internal ParameterPromptDialog(ReportEngine engine, ReportRequest baseRequest, IReadOnlyList<ParameterInfo> parameters)
        {
            _engine = engine;
            _baseRequest = baseRequest;
            Text = "Report Parameters";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(440, Math.Min(520, 90 + parameters.Count * 42));
            BuildLayout(parameters);
        }

        private sealed class ParamRow
        {
            public ParameterInfo Info = null!;
            public CheckBox? Bool;
            public DateTimePicker? DateFrom;
            public DateTimePicker? DateTo;
            public NumericUpDown? NumFrom;
            public NumericUpDown? NumTo;
            public ComboBox? Combo;
            public CheckedListBox? CheckedList;
            public TextBox? Text;
            public object? PendingSelect;
        }

        private sealed class OptionItem
        {
            public string Label = "";
            public object? Value;
            public override string ToString() => Label;
        }

        private void BuildLayout(IReadOnlyList<ParameterInfo> parameters)
        {
            var scroll = new Panel { Dock = DockStyle.Fill, AutoScroll = true };
            var table = new TableLayoutPanel
            {
                Dock = DockStyle.Top, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                ColumnCount = 2, Padding = new Padding(12),
            };
            table.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

            foreach (var info in parameters)
            {
                var row = new ParamRow { Info = info };
                var initial = _baseRequest.Parameters.TryGetValue(info.Name, out var v) ? v : info.DefaultValue;
                var input = BuildInputControl(row, initial);
                var label = new Label
                {
                    Text = (info.Prompt ?? info.Name) + (info.Required ? " *" : ""),
                    AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(3, 7, 8, 3),
                };
                table.RowCount++;
                table.Controls.Add(label, 0, table.RowCount - 1);
                table.Controls.Add(input, 1, table.RowCount - 1);
                _rows.Add(row);
            }

            // cascading query-backed lists: refresh a dynamic-values row whenever one of its parent rows changes
            foreach (var row in _rows.Where(r => r.Info.DynamicValues != null))
            {
                var parents = new HashSet<string>(row.Info.DynamicValues!.ParentNames());
                foreach (var parentRow in _rows.Where(r => parents.Contains(r.Info.Name)))
                    WireChange(parentRow, () => _ = RefreshDynamicOptionsAsync(row));
                _ = RefreshDynamicOptionsAsync(row);
            }

            var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, Height = 44, Padding = new Padding(8) };
            var ok = new Button { Text = "OK", AutoSize = true };
            ok.Click += OnOk;
            var cancel = new Button { Text = "Cancel", DialogResult = DialogResult.Cancel, AutoSize = true };
            buttons.Controls.Add(ok);
            buttons.Controls.Add(cancel);
            AcceptButton = ok;
            CancelButton = cancel;

            scroll.Controls.Add(table);
            Controls.Add(scroll);
            Controls.Add(buttons);
        }

        private Control BuildInputControl(ParamRow row, object? initial)
        {
            var info = row.Info;
            if (info.Type == "boolean")
            {
                row.Bool = new CheckBox { Checked = initial is bool b && b, AutoSize = true };
                return row.Bool;
            }
            if (info.AllowRange && (info.Type == "date" || info.Type == "datetime"))
            {
                var (min, max) = RangeOf(initial);
                row.DateFrom = new DateTimePicker { Width = 110, Value = TryDate(min, out var dmin) ? dmin : DateTime.Today };
                row.DateTo = new DateTimePicker { Width = 110, Value = TryDate(max, out var dmax) ? dmax : DateTime.Today };
                return Pair(row.DateFrom, row.DateTo);
            }
            if (info.AllowRange)
            {
                var (min, max) = RangeOf(initial);
                row.NumFrom = NumericBox(info.Type, min);
                row.NumTo = NumericBox(info.Type, max);
                return Pair(row.NumFrom, row.NumTo);
            }
            if (info.Type == "date" || info.Type == "datetime")
            {
                row.DateFrom = new DateTimePicker
                {
                    Width = 160,
                    Format = info.Type == "datetime" ? DateTimePickerFormat.Custom : DateTimePickerFormat.Short,
                    CustomFormat = info.Type == "datetime" ? "yyyy-MM-dd HH:mm" : null,
                    Value = TryDate(initial, out var d) ? d : DateTime.Today,
                };
                return row.DateFrom;
            }
            if (info.Type == "number" || info.Type == "currency")
            {
                row.NumFrom = NumericBox(info.Type, initial);
                return row.NumFrom;
            }
            if (info.MultiValue && (info.Values != null || info.DynamicValues != null))
            {
                row.CheckedList = new CheckedListBox { Width = 260, Height = 70, CheckOnClick = true };
                if (info.Values != null) ApplyOptions(row, info.Values, initial);
                return row.CheckedList;
            }
            if (info.Values != null || info.DynamicValues != null)
            {
                row.Combo = new ComboBox { Width = 200, DropDownStyle = ComboBoxStyle.DropDownList };
                if (info.Values != null) ApplyOptions(row, info.Values, initial);
                return row.Combo;
            }
            row.Text = new TextBox { Width = 220, Text = initial?.ToString() ?? "" };
            return row.Text;
        }

        private static bool TryDate(object? value, out DateTime result)
        {
            switch (value)
            {
                case DateTime dt: result = dt; return true;
                case string s when DateTime.TryParse(s, System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.RoundtripKind | System.Globalization.DateTimeStyles.AdjustToUniversal, out var parsed):
                    result = parsed; return true;
                default: result = default; return false;
            }
        }

        private static (object? Min, object? Max) RangeOf(object? initial) =>
            initial is IDictionary<string, object?> d ? (d.TryGetValue("min", out var mn) ? mn : null, d.TryGetValue("max", out var mx) ? mx : null) : (null, null);

        private static NumericUpDown NumericBox(string type, object? initial) => new NumericUpDown
        {
            Width = 110, Minimum = -1_000_000_000, Maximum = 1_000_000_000,
            DecimalPlaces = type == "currency" ? 2 : 0,
            Value = initial switch { double dd => (decimal)dd, long ll => ll, int ii => ii, decimal de => de, _ => 0m },
        };

        private static Control Pair(Control from, Control to)
        {
            var panel = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight };
            panel.Controls.Add(from);
            panel.Controls.Add(new Label { Text = " to ", AutoSize = true, Margin = new Padding(4, 6, 4, 3) });
            panel.Controls.Add(to);
            return panel;
        }

        private static void WireChange(ParamRow row, Action action)
        {
            if (row.Combo != null) row.Combo.SelectedIndexChanged += (s, e) => action();
            if (row.CheckedList != null) row.CheckedList.ItemCheck += (s, e) => row.CheckedList.BeginInvoke(action);
            if (row.Text != null) row.Text.TextChanged += (s, e) => action();
            if (row.DateFrom != null) row.DateFrom.ValueChanged += (s, e) => action();
            if (row.NumFrom != null) row.NumFrom.ValueChanged += (s, e) => action();
            if (row.Bool != null) row.Bool.CheckedChanged += (s, e) => action();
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
            using (var w = new System.Text.Json.Utf8JsonWriter(ms))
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
            if (row.CheckedList != null)
            {
                row.CheckedList.Items.Clear();
                var selected = select as IEnumerable<object?>;
                foreach (var o in options)
                {
                    var item = new OptionItem { Label = o.Label, Value = o.Value };
                    var isChecked = selected != null && selected.Any(v => Equals(v, o.Value));
                    row.CheckedList.Items.Add(item, isChecked);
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
            if (info.Type == "boolean") return row.Bool!.Checked;
            if (info.AllowRange && row.DateFrom != null && row.DateTo != null)
                return new Dictionary<string, object?> { ["min"] = row.DateFrom.Value, ["max"] = row.DateTo.Value };
            if (info.AllowRange && row.NumFrom != null && row.NumTo != null)
                return new Dictionary<string, object?> { ["min"] = (double)row.NumFrom.Value, ["max"] = (double)row.NumTo.Value };
            if (info.MultiValue && row.CheckedList != null)
                return row.CheckedList.CheckedItems.Cast<object>().Select(i => i is OptionItem oi ? oi.Value : i).ToList();
            if (row.DateFrom != null) return row.DateFrom.Value;
            if (row.NumFrom != null) return (double)row.NumFrom.Value;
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

        private void OnOk(object? sender, EventArgs e)
        {
            foreach (var row in _rows)
            {
                row.PendingSelect = ReadValue(row);
                if (row.Info.Required && IsEmpty(row.PendingSelect))
                {
                    MessageBox.Show(this, (row.Info.Prompt ?? row.Info.Name) + " is required.", "Report Parameters", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
            }
            foreach (var row in _rows) Result[row.Info.Name] = row.PendingSelect;
            DialogResult = DialogResult.OK;
            Close();
        }
    }
}
