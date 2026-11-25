"""
Ready-made ``data_source`` for ``sql`` sources (any DB-API 2.0 driver: sqlite3, pyodbc, pymssql, ...).

    from reportdesigner import ReportEngine, SqlProvider
    sql = SqlProvider({"main": lambda: pyodbc.connect(CONN_STR)})   # factory: one connection per query
    ReportEngine(data_source=sql)

The report's ``connection`` names a registry entry (empty -> the first one). ``@Name`` tokens in the
query are bound from the report parameters of the same name (missing -> NULL); quoted strings,
"identifiers", [identifiers] and comments are left alone.
"""
from __future__ import annotations

import re
import sys
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple, Union

__all__ = ["SqlProvider", "bind_named"]

_NAME_START = re.compile(r"[A-Za-z_]")
_WORD = re.compile(r"\w")


def bind_named(text: str, placeholder: Callable[[int, str], str] = lambda i, n: "?", escape_percent: bool = False) -> Tuple[str, List[str]]:
    """Rewrite ``@Name`` (outside quotes/comments) with ``placeholder(index, name)``; returns (text, names in order)."""
    names: List[str] = []
    out: List[str] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in "'\"`":
            j = i + 1
            while j < n:
                if text[j] == c:
                    if j + 1 < n and text[j + 1] == c:
                        j += 2
                        continue
                    break
                j += 1
            seg = text[i:j + 1]
            out.append(seg.replace("%", "%%") if escape_percent else seg)
            i = j + 1
        elif c == "[":
            j = text.find("]", i)
            e = n if j < 0 else j + 1
            out.append(text[i:e])
            i = e
        elif c == "-" and text[i + 1:i + 2] == "-":
            j = text.find("\n", i)
            if j < 0:
                j = n
            out.append(text[i:j].replace("%", "%%") if escape_percent else text[i:j])
            i = j
        elif c == "/" and text[i + 1:i + 2] == "*":
            j = text.find("*/", i + 2)
            e = n if j < 0 else j + 2
            out.append(text[i:e].replace("%", "%%") if escape_percent else text[i:e])
            i = e
        elif c == "@" and _NAME_START.match(text[i + 1:i + 2] or " ") and not (i > 0 and (text[i - 1] == "@" or _WORD.match(text[i - 1]))):
            j = i + 1
            while j < n and _WORD.match(text[j]):
                j += 1
            names.append(text[i + 1:j])
            out.append(placeholder(len(names), names[-1]))
            i = j
        else:
            out.append("%%" if escape_percent and c == "%" else c)
            i += 1
    return "".join(out), names


def _db_value(v: Any) -> Any:
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (dict, list)):
        import json
        return json.dumps(v)
    return v


Connect = Union[Callable[[], Any], Any]


class SqlProvider:
    """``SqlProvider({"name": factory_or_connection, ...})`` — pass the instance as ``data_source``."""

    def __init__(self, connections: Mapping[str, Connect], paramstyle: Optional[str] = None) -> None:
        if not connections:
            raise ValueError("SqlProvider needs at least one connection")
        self._conns: Dict[str, Connect] = dict(connections)
        self._paramstyle = paramstyle

    @staticmethod
    def _style(conn: Any, forced: Optional[str]) -> str:
        if forced:
            return forced
        mod = sys.modules.get(type(conn).__module__.split(".")[0])
        style = getattr(mod, "paramstyle", None)
        if style is None:
            # pyodbc / sqlite3 connection classes live in C modules that do expose paramstyle; default to qmark
            style = "qmark"
        return style

    def __call__(self, ds: Dict[str, Any], params: Dict[str, Any]) -> List[Dict[str, Any]]:
        if ds.get("type") != "sql":
            raise ValueError('SqlProvider handles only "sql" sources, not "%s" (source "%s")' % (ds.get("type"), ds.get("name")))
        key = ds.get("connection") or next(iter(self._conns))
        if key not in self._conns:
            raise ValueError('connection "%s" is not registered (source "%s"); registered: %s' % (key, ds.get("name"), ", ".join(self._conns)))
        query = ds.get("query")
        if not query:
            raise ValueError('source "%s" has no query' % ds.get("name"))
        entry = self._conns[key]
        is_factory = callable(entry) and not hasattr(entry, "cursor")
        conn = entry() if is_factory else entry
        try:
            style = self._style(conn, self._paramstyle)
            ph = {
                "qmark": lambda i, n: "?",
                "numeric": lambda i, n: ":%d" % i,
                "named": lambda i, n: ":p%d" % i,
                "format": lambda i, n: "%s",
                "pyformat": lambda i, n: "%%(p%d)s" % i,
            }.get(style)
            if ph is None:
                raise ValueError("unsupported paramstyle: %s" % style)
            text, names = bind_named(query, ph, escape_percent=style in ("format", "pyformat"))
            values = [_db_value(params.get(nm)) for nm in names]
            if style in ("named", "pyformat"):
                args: Any = {"p%d" % (i + 1): v for i, v in enumerate(values)}
            else:
                args = values
            cur = conn.cursor()
            try:
                cur.execute(text, args)
                if cur.description is None:
                    return []
                cols = [d[0] for d in cur.description]
                return [dict(zip(cols, row)) for row in cur.fetchall()]
            finally:
                close = getattr(cur, "close", None)
                if close:
                    close()
        finally:
            if is_factory:
                close = getattr(conn, "close", None)
                if close:
                    close()
