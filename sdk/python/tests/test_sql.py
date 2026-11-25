import json
import sqlite3
import unittest
from pathlib import Path

from reportdesigner import ReportEngine, SqlProvider, bind_named

FX = Path(__file__).resolve().parents[2] / "fixtures"
SQL = json.loads((FX / "sql-request.json").read_text("utf-8"))


def memdb():
    db = sqlite3.connect(":memory:")
    db.executescript("create table t(Name text, r text); insert into t values ('Ada','EU'),('Grace','US'),('Linus','EU');")
    return db


class SqlProviderTests(unittest.TestCase):
    def test_bind_named_skips_strings_identifiers_comments(self):
        text, names = bind_named("select '@no', \"@no\", [@no], @@ROWCOUNT, @A, @b_2 -- @c\n from t /* @d */ where x=@A")
        self.assertEqual(names, ["A", "b_2", "A"])
        self.assertEqual(text, "select '@no', \"@no\", [@no], @@ROWCOUNT, ?, ? -- @c\n from t /* @d */ where x=?")

    def test_percent_is_escaped_for_format_styles(self):
        text, names = bind_named("select 'a%' as x where y like '%q' and z=@Z", lambda i, n: "%s", escape_percent=True)
        self.assertEqual(text, "select 'a%%' as x where y like '%%q' and z=%s")
        self.assertEqual(names, ["Z"])

    def test_renders_sqlite_with_bound_parameters(self):
        db = memdb()
        with ReportEngine(data_source=SqlProvider({"main": db})) as e:
            html = e.render(SQL)
            self.assertIn("Ada", html)
            self.assertIn("Linus", html)
            self.assertNotIn("Grace", html)
            self.assertIn("Grace", e.render({**SQL, "parameters": {"Region": "US"}}))

    def test_factory_connection_is_opened_and_closed_per_query(self):
        opened = []

        class Conn(sqlite3.Connection):
            closed = False

            def close(self):
                self.closed = True
                super().close()

        def factory():
            c = sqlite3.connect(":memory:", factory=Conn)
            c.executescript("create table t(Name text, r text); insert into t values ('Ada','EU');")
            opened.append(c)
            return c

        p = SqlProvider({"main": factory})
        rows = p({"name": "q", "type": "sql", "connection": "main", "query": "select Name from t where r=@Region"}, {"Region": "EU"})
        self.assertEqual(rows, [{"Name": "Ada"}])
        self.assertTrue(opened[0].closed)

    def test_named_and_qmark_styles(self):
        db = memdb()
        for style in ("named", "qmark"):
            p = SqlProvider({"m": db}, paramstyle=style)
            rows = p({"name": "q", "type": "sql", "query": "select Name from t where r=@R and Name<>@N order by Name"}, {"R": "EU", "N": "Ada"})
            self.assertEqual(rows, [{"Name": "Linus"}], style)

    def test_errors(self):
        p = SqlProvider({"a": memdb()})
        with self.assertRaisesRegex(ValueError, 'connection "zzz" is not registered'):
            p({"name": "q", "type": "sql", "connection": "zzz", "query": "select 1"}, {})
        with self.assertRaisesRegex(ValueError, 'only "sql"'):
            p({"name": "q", "type": "rest"}, {})
        with self.assertRaises(ValueError):
            SqlProvider({})
        with ReportEngine(data_source=SqlProvider({"main": memdb()})) as e:
            bad = json.loads(json.dumps(SQL))
            bad["report"]["dataSources"][0]["query"] = "select nope from nowhere"
            with self.assertRaisesRegex(Exception, "nowhere"):
                e.render(bad)


if __name__ == "__main__":
    unittest.main()
