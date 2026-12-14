package dev.reportdesigner.viewer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.reportdesigner.ReportEngine;
import dev.reportdesigner.ReportException;

import javax.swing.*;
import javax.swing.event.ChangeEvent;
import java.awt.*;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A dialog built on the fly from a report's {@code parameters} schema: one labeled input per parameter (text
 * field, number/date spinner(s), checkbox, or a combo/checkbox list for a static or query-backed value list),
 * with cascading query-backed lists refreshed as their parent parameters change. Shown automatically by
 * {@link ReportViewer#load} and {@link ReportViewer#editParameters}.
 */
final class ParameterPromptDialog extends JDialog {

    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "reportdesigner-viewer-params");
        t.setDaemon(true);
        return t;
    });
    private static final DateTimeFormatter TIME_FORMAT = DateTimeFormatter.ofPattern("HH:mm");

    private final ObjectMapper mapper = new ObjectMapper();
    private final ReportEngine engine;
    private final ObjectNode baseRequest;
    private final List<Row> rows = new ArrayList<>();
    private final Map<String, Object> result = new LinkedHashMap<>();
    private boolean accepted;

    ParameterPromptDialog(Window owner, ReportEngine engine, ObjectNode baseRequest, List<ParameterInfo> parameters) {
        super(owner, "Report Parameters", ModalityType.APPLICATION_MODAL);
        this.engine = engine;
        this.baseRequest = baseRequest;
        buildLayout(parameters);
        setSize(460, Math.min(560, 150 + parameters.size() * 46));
        setLocationRelativeTo(owner);
        setResizable(false);
    }

    boolean isAccepted() { return accepted; }

    /** The chosen values, keyed by parameter name, once the dialog closes with {@link #isAccepted()} true. */
    Map<String, JsonNode> getResult() {
        Map<String, JsonNode> json = new LinkedHashMap<>();
        for (Map.Entry<String, Object> e : result.entrySet()) json.put(e.getKey(), mapper.valueToTree(e.getValue()));
        return json;
    }

    // one native-control change notification point per row: every input control a row owns calls
    // Row.notifyChanged() when the user edits it (including checkboxes recreated on every applyOptions call
    // for a checkbox-list row), so cascading refreshes don't need to know which kind of control a parent uses.
    private static final class Row {
        ParameterInfo info;
        JCheckBox bool;
        JSpinner dateFrom;
        JSpinner dateTo;
        JTextField timeFrom; // "HH:mm", only for a single (non-range) "datetime" parameter
        JSpinner numFrom;
        JSpinner numTo;
        JComboBox<Option> combo;
        JPanel checkListPanel;
        JTextField text;
        Object pendingSelect;
        final List<Runnable> changeActions = new ArrayList<>();
        void notifyChanged() { for (Runnable r : changeActions) r.run(); }
    }

    private void buildLayout(List<ParameterInfo> parameters) {
        JPanel grid = new JPanel(new GridBagLayout());
        grid.setBorder(BorderFactory.createEmptyBorder(12, 12, 12, 12));
        GridBagConstraints labelC = new GridBagConstraints();
        labelC.gridx = 0; labelC.anchor = GridBagConstraints.NORTHWEST; labelC.insets = new Insets(4, 0, 4, 8);
        GridBagConstraints inputC = new GridBagConstraints();
        inputC.gridx = 1; inputC.anchor = GridBagConstraints.NORTHWEST; inputC.weightx = 1; inputC.fill = GridBagConstraints.HORIZONTAL;
        inputC.insets = new Insets(4, 0, 4, 0);

        int y = 0;
        for (ParameterInfo info : parameters) {
            Row row = new Row();
            row.info = info;
            Object initial = currentValue(info.name);
            if (initial == null) initial = info.defaultValue;
            JComponent input = buildInputControl(row, initial);
            JLabel label = new JLabel((info.prompt != null ? info.prompt : info.name) + (info.required ? " *" : ""));
            labelC.gridy = y; inputC.gridy = y;
            grid.add(label, labelC);
            grid.add(input, inputC);
            rows.add(row);
            y++;
        }

        // cascading query-backed lists: refresh a dynamic-values row whenever one of its parent rows changes
        for (Row row : rows) {
            if (row.info.dynamicValues == null) continue;
            Set<String> parents = new HashSet<>(row.info.dynamicValues.parentNames());
            for (Row parentRow : rows) {
                if (parents.contains(parentRow.info.name)) parentRow.changeActions.add(() -> refreshDynamicOptionsAsync(row));
            }
            refreshDynamicOptionsAsync(row);
        }

        JButton ok = new JButton("OK");
        JButton cancel = new JButton("Cancel");
        ok.addActionListener(e -> onOk());
        cancel.addActionListener(e -> { accepted = false; dispose(); });
        getRootPane().setDefaultButton(ok);
        JPanel buttons = new JPanel(new FlowLayout(FlowLayout.RIGHT));
        buttons.add(ok);
        buttons.add(cancel);

        setLayout(new BorderLayout());
        add(new JScrollPane(grid), BorderLayout.CENTER);
        add(buttons, BorderLayout.SOUTH);
    }

    private Object currentValue(String name) {
        JsonNode params = baseRequest.get("parameters");
        if (params == null || !params.has(name)) return null;
        return ParameterSchema.toJava(params.get(name));
    }

    private JComponent buildInputControl(Row row, Object initial) {
        ParameterInfo info = row.info;
        if ("boolean".equals(info.type)) {
            row.bool = new JCheckBox();
            row.bool.setSelected(initial instanceof Boolean && (Boolean) initial);
            row.bool.addActionListener(e -> row.notifyChanged());
            return row.bool;
        }
        if (info.allowRange && ("date".equals(info.type) || "datetime".equals(info.type))) {
            Object[] range = rangeOf(initial);
            row.dateFrom = newDateSpinner(range[0]);
            row.dateTo = newDateSpinner(range[1]);
            row.dateFrom.addChangeListener(onSpinnerChanged(row));
            row.dateTo.addChangeListener(onSpinnerChanged(row));
            return pair(row.dateFrom, row.dateTo, " to ");
        }
        if (info.allowRange) {
            Object[] range = rangeOf(initial);
            row.numFrom = newNumberSpinner(range[0]);
            row.numTo = newNumberSpinner(range[1]);
            row.numFrom.addChangeListener(onSpinnerChanged(row));
            row.numTo.addChangeListener(onSpinnerChanged(row));
            return pair(row.numFrom, row.numTo, " to ");
        }
        if ("date".equals(info.type) || "datetime".equals(info.type)) {
            row.dateFrom = newDateSpinner(initial);
            row.dateFrom.addChangeListener(onSpinnerChanged(row));
            if ("datetime".equals(info.type)) {
                row.timeFrom = new JTextField(timeOf(initial), 5);
                row.timeFrom.getDocument().addDocumentListener(onTextChanged(row));
                return pair(row.dateFrom, row.timeFrom, " ");
            }
            return row.dateFrom;
        }
        if ("number".equals(info.type) || "currency".equals(info.type)) {
            row.numFrom = newNumberSpinner(initial);
            row.numFrom.addChangeListener(onSpinnerChanged(row));
            return row.numFrom;
        }
        if (info.multiValue && (info.values != null || info.dynamicValues != null)) {
            row.checkListPanel = new JPanel();
            row.checkListPanel.setLayout(new BoxLayout(row.checkListPanel, BoxLayout.Y_AXIS));
            JScrollPane scroller = new JScrollPane(row.checkListPanel);
            scroller.setPreferredSize(new Dimension(260, 76));
            if (info.values != null) applyOptions(row, info.values, initial);
            return scroller;
        }
        if (info.values != null || info.dynamicValues != null) {
            row.combo = new JComboBox<>();
            row.combo.addActionListener(e -> row.notifyChanged());
            if (info.values != null) applyOptions(row, info.values, initial);
            return row.combo;
        }
        row.text = new JTextField(initial != null ? String.valueOf(initial) : "");
        row.text.getDocument().addDocumentListener(onTextChanged(row));
        return row.text;
    }

    private javax.swing.event.ChangeListener onSpinnerChanged(Row row) {
        return (ChangeEvent e) -> row.notifyChanged();
    }

    private javax.swing.event.DocumentListener onTextChanged(Row row) {
        return new javax.swing.event.DocumentListener() {
            @Override public void insertUpdate(javax.swing.event.DocumentEvent e) { row.notifyChanged(); }
            @Override public void removeUpdate(javax.swing.event.DocumentEvent e) { row.notifyChanged(); }
            @Override public void changedUpdate(javax.swing.event.DocumentEvent e) { row.notifyChanged(); }
        };
    }

    // Swing's built-in date editor: a JSpinner with a SpinnerDateModel, the closest native equivalent to
    // WinForms' DateTimePicker / WPF's DatePicker.
    private static JSpinner newDateSpinner(Object initial) {
        JSpinner spinner = new JSpinner(new SpinnerDateModel());
        spinner.setEditor(new JSpinner.DateEditor(spinner, "yyyy-MM-dd"));
        spinner.setValue(toDate(initial));
        return spinner;
    }

    private static JSpinner newNumberSpinner(Object initial) {
        double value = initial instanceof Number ? ((Number) initial).doubleValue() : 0;
        return new JSpinner(new SpinnerNumberModel(value, -1.0e15, 1.0e15, 1));
    }

    private static Date toDate(Object initial) {
        LocalDate d = tryDate(initial);
        // a plain java.util.Date, never java.sql.Date: java.sql.Date.toInstant() throws
        // UnsupportedOperationException, and spinnerDate() below needs toInstant() to work on whatever
        // the spinner returns, including this never-edited initial value.
        return Date.from((d != null ? d : LocalDate.now()).atStartOfDay(java.time.ZoneOffset.UTC).toInstant());
    }

    private static LocalDate tryDate(Object value) {
        if (value instanceof Date) return ((Date) value).toInstant().atZone(java.time.ZoneOffset.UTC).toLocalDate();
        if (value instanceof String) {
            try { return java.time.OffsetDateTime.parse((String) value).toLocalDate(); }
            catch (DateTimeParseException ignored) { /* fall through */ }
            try { return LocalDate.parse((String) value); }
            catch (DateTimeParseException ignored) { /* not a recognizable date */ }
        }
        return null;
    }

    private static String timeOf(Object initial) {
        if (initial instanceof String) {
            try { return java.time.OffsetDateTime.parse((String) initial).toLocalTime().format(TIME_FORMAT); }
            catch (DateTimeParseException ignored) { /* fall through to default */ }
        }
        return "00:00";
    }

    private static Object[] rangeOf(Object initial) {
        if (initial instanceof Map) {
            Map<?, ?> m = (Map<?, ?>) initial;
            return new Object[] { m.get("min"), m.get("max") };
        }
        return new Object[] { null, null };
    }

    private static JComponent pair(JComponent from, JComponent to, String separator) {
        JPanel panel = new JPanel(new FlowLayout(FlowLayout.LEFT, 4, 0));
        panel.add(from);
        panel.add(new JLabel(separator));
        panel.add(to);
        return panel;
    }

    private void refreshDynamicOptionsAsync(Row row) {
        DynamicValuesInfo info = row.info.dynamicValues;
        List<String> parentNames = info.parentNames();
        Map<String, Object> current = new LinkedHashMap<>();
        for (Row r : rows) current.put(r.info.name, readValue(r));
        for (String parentName : parentNames) {
            if (isEmpty(current.get(parentName))) {
                applyOptions(row, Collections.emptyList(), null);
                return;
            }
        }
        EXECUTOR.execute(() -> {
            List<Option> options;
            try {
                String requestJson = buildOptionsRequestJson(row.info.name, current);
                String json = engine.parameterOptions(requestJson);
                options = parseOptions(json);
            } catch (ReportException ex) {
                options = Collections.emptyList();
            }
            List<Option> finalOptions = options;
            SwingUtilities.invokeLater(() -> applyOptions(row, finalOptions, row.pendingSelect));
        });
    }

    private String buildOptionsRequestJson(String parameterName, Map<String, Object> currentValues) {
        ObjectNode req = ReportViewer.cloneWithoutParameters(mapper, baseRequest);
        ObjectNode params = req.putObject("parameters");
        for (Map.Entry<String, Object> e : currentValues.entrySet()) params.set(e.getKey(), mapper.valueToTree(e.getValue()));
        ObjectNode withParameter = mapper.createObjectNode();
        withParameter.put("parameter", parameterName);
        withParameter.setAll(req);
        return withParameter.toString();
    }

    private List<Option> parseOptions(String json) {
        List<Option> list = new ArrayList<>();
        try {
            JsonNode arr = mapper.readTree(json);
            if (arr.isArray()) for (JsonNode el : arr) list.add(new Option(el.path("label").asText(""), ParameterSchema.toJava(el.get("value"))));
        } catch (com.fasterxml.jackson.core.JsonProcessingException ignored) { /* leave list empty */ }
        return list;
    }

    private void applyOptions(Row row, List<Option> options, Object select) {
        if (row.combo != null) {
            row.combo.removeAllItems();
            for (Option o : options) row.combo.addItem(o);
            selectMatching(row.combo, select);
        }
        if (row.checkListPanel != null) {
            row.checkListPanel.removeAll();
            List<?> selected = (select instanceof List) ? (List<?>) select : null;
            for (Option o : options) {
                boolean isChecked = selected != null && selected.stream().anyMatch(v -> java.util.Objects.equals(v, o.value));
                JCheckBox cb = new JCheckBox(o.label, isChecked);
                cb.putClientProperty("option", o);
                cb.addActionListener(e -> row.notifyChanged());
                row.checkListPanel.add(cb);
            }
            row.checkListPanel.revalidate();
            row.checkListPanel.repaint();
        }
    }

    private static void selectMatching(JComboBox<Option> combo, Object value) {
        if (value != null) {
            for (int i = 0; i < combo.getItemCount(); i++) {
                if (java.util.Objects.equals(combo.getItemAt(i).value, value)) { combo.setSelectedIndex(i); return; }
            }
        }
        combo.setSelectedIndex(combo.getItemCount() > 0 ? 0 : -1);
    }

    private Object readValue(Row row) {
        ParameterInfo info = row.info;
        if ("boolean".equals(info.type)) return row.bool != null && row.bool.isSelected();
        if (info.allowRange && row.dateFrom != null && row.dateTo != null) {
            // Jackson has no built-in serializer for java.time types without the jsr310 module, which this
            // module doesn't depend on, so these are plain ISO-8601 strings, not LocalDate objects.
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("min", spinnerDate(row.dateFrom).toString());
            m.put("max", spinnerDate(row.dateTo).toString());
            return m;
        }
        if (info.allowRange && row.numFrom != null && row.numTo != null) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("min", (Double) row.numFrom.getValue());
            m.put("max", (Double) row.numTo.getValue());
            return m;
        }
        if (info.multiValue && row.checkListPanel != null) {
            List<Object> values = new ArrayList<>();
            for (Component c : row.checkListPanel.getComponents()) {
                if (c instanceof JCheckBox && ((JCheckBox) c).isSelected()) {
                    Option o = (Option) ((JCheckBox) c).getClientProperty("option");
                    if (o != null) values.add(o.value);
                }
            }
            return values;
        }
        if (row.dateFrom != null) {
            LocalDate date = spinnerDate(row.dateFrom);
            if (row.timeFrom != null) {
                try {
                    LocalTime time = LocalTime.parse(row.timeFrom.getText().trim(), TIME_FORMAT);
                    return LocalDateTime.of(date, time) + "Z"; // ISO-8601 UTC, matching the engine's own convention
                } catch (DateTimeParseException ignored) { /* keep the date-only value below */ }
            }
            return date.toString();
        }
        if (row.numFrom != null) return (Double) row.numFrom.getValue();
        if (row.combo != null) {
            Option o = (Option) row.combo.getSelectedItem();
            return o != null ? o.value : null;
        }
        return row.text != null ? row.text.getText() : null;
    }

    private static LocalDate spinnerDate(JSpinner spinner) {
        return ((Date) spinner.getValue()).toInstant().atZone(java.time.ZoneOffset.UTC).toLocalDate();
    }

    private static boolean isEmpty(Object value) {
        if (value == null) return true;
        if (value instanceof String) return ((String) value).isEmpty();
        if (value instanceof java.util.Collection) return ((java.util.Collection<?>) value).isEmpty();
        return false;
    }

    private void onOk() {
        for (Row row : rows) {
            row.pendingSelect = readValue(row);
            if (row.info.required && isEmpty(row.pendingSelect)) {
                JOptionPane.showMessageDialog(this, (row.info.prompt != null ? row.info.prompt : row.info.name) + " is required.",
                        "Report Parameters", JOptionPane.WARNING_MESSAGE);
                return;
            }
        }
        for (Row row : rows) result.put(row.info.name, row.pendingSelect);
        accepted = true;
        dispose();
    }
}
