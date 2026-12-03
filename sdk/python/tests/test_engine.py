import json
import unittest
from pathlib import Path

from reportdesigner import ReportEngine, ReportError, features_used, native_version

FX = Path(__file__).resolve().parents[2] / "fixtures"
INVOICE = json.loads((FX / "invoice-request.json").read_text("utf-8"))
SQL = json.loads((FX / "sql-request.json").read_text("utf-8"))


class EngineTests(unittest.TestCase):
    def test_invoice_html_matches_golden(self):
        with ReportEngine() as e:
            self.assertEqual(e.render(INVOICE), (FX / "invoice.golden.html").read_text("utf-8"))

    def test_excel_and_word_export(self):
        with ReportEngine() as e:
            xlsx, docx = e.render(INVOICE, "xlsx"), e.render(INVOICE, "docx")
        self.assertTrue(xlsx.startswith(b"PK") and b"xl/worksheets/sheet1.xml" in xlsx)
        self.assertTrue(docx.startswith(b"PK") and b"word/document.xml" in docx)
        with self.assertRaises(ValueError):
            ReportEngine().render(INVOICE, "rtf")

    def test_invoice_pdf_matches_golden(self):
        with ReportEngine() as e:
            self.assertEqual(e.render(INVOICE, "pdf"), (FX / "invoice.golden.pdf").read_bytes())

    def test_sql_callback_gets_definition_and_defaulted_parameters(self):
        seen = []
        def rows(ds, params):
            seen.append((ds, params))
            return [{"Name": "Ada"}, {"Name": "Grace"}]
        with ReportEngine(data_source=rows) as e:
            html = e.render(SQL)
        self.assertIn("Ada", html); self.assertIn("Grace", html)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][0]["connection"], "main")
        self.assertEqual(seen[0][1]["Region"], "EU")

    def test_callback_error_message_is_propagated(self):
        def boom(ds, params): raise RuntimeError("database offline")
        with ReportEngine(data_source=boom) as e:
            with self.assertRaisesRegex(ReportError, "database offline"):
                e.render(SQL)

    def test_clear_errors(self):
        e = ReportEngine()
        with self.assertRaisesRegex(ReportError, "host provider"):
            e.render(SQL)
        with self.assertRaises(ReportError):
            e.render_html({})
        e.close()
        with self.assertRaisesRegex(ReportError, "closed"):
            e.render(SQL)

    def test_values_python_types_serialise(self):
        import datetime, decimal
        with ReportEngine(data_source=lambda ds, p: [{"Name": "x", "When": datetime.datetime(2026, 1, 2, 3, 4, 5), "Amt": decimal.Decimal("1.50")}]) as e:
            self.assertIn("x", e.render(SQL))

    def test_features_and_version(self):
        self.assertGreater(len(features_used(INVOICE["report"])["used"]), 3)
        self.assertRegex(native_version(), r"^\d+\.\d+\.\d+")

    def test_threads_can_render_concurrently(self):
        from concurrent.futures import ThreadPoolExecutor
        with ReportEngine() as e, ThreadPoolExecutor(8) as ex:
            outs = list(ex.map(lambda _: e.render(INVOICE), range(32)))
        self.assertTrue(all(o == outs[0] for o in outs))


    def test_parameter_options_cascade(self):
        report = {
            "version": "1.0", "dataSource": "d", "dataSources": [{"name": "d", "type": "memory"}, {"name": "cities", "type": "memory"}],
            "parameters": [{"name": "City", "type": "string", "dynamicValues": {"source": "cities", "labelField": "Name", "valueField": "Id", "dependsOn": ["Country=CountryCode"]}}],
            "sections": {"details": {"height": 10, "items": []}},
        }
        data = {"cities": [{"Id": 1, "Name": "Dhaka", "CountryCode": "BD"}, {"Id": 3, "Name": "London", "CountryCode": "GB"}]}
        with ReportEngine() as e:
            self.assertEqual(e.parameter_options(report, "City", data=data), [])
            self.assertEqual(e.parameter_options(report, "City", data=data, parameters={"Country": "BD"}), [{"label": "Dhaka", "value": 1}])
            with self.assertRaises(ReportError):
                e.parameter_options(report, "Nope", data=data)


if __name__ == "__main__":
    unittest.main()
