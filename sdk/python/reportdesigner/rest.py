"""
Ready-made ``data_source`` for ``rest`` sources: an HTTP GET to a JSON endpoint (stdlib only).

    from reportdesigner import ReportEngine, RestProvider
    rest = RestProvider({"main": "https://api.example.com/"})
    ReportEngine(data_source=rest)

The report's ``connection`` names a registry entry (empty -> the first one). ``query`` is a path (joined
to the base URL) or a full URL, with ``@Name`` tokens replaced by the URL-encoded value of the report
parameter of the same name (missing -> empty string). The response body must be JSON: either an array, or
an object with exactly one array-valued property (so ``{"data": [...]}``-style envelopes work too).

A connection may instead be a function ``(url, params) -> rows`` for full control (auth headers, a
different HTTP method, pagination, a mock in tests, ...); ``url`` is the query with ``@Name`` already
substituted.
"""
from __future__ import annotations

import json as _json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Mapping, Union

__all__ = ["RestProvider", "substitute"]


def substitute(text: str, params: Mapping[str, Any]) -> str:
    """Replaces ``@Name`` (outside quoted strings) with the URL-encoded value of ``params[Name]`` (missing/null -> "")."""
    out: List[str] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in "'\"":
            j = i + 1
            while j < n and text[j] != c:
                j += 1
            e = min(j + 1, n)
            out.append(text[i:e])
            i = e
        elif c == "@" and (text[i + 1:i + 2].isalpha() or text[i + 1:i + 2] == "_") and not (i > 0 and (text[i - 1] == "@" or text[i - 1].isalnum() or text[i - 1] == "_")):
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] == "_"):
                j += 1
            name = text[i + 1:j]
            v = params.get(name)
            out.append(urllib.parse.quote(str(v), safe="") if v is not None else "")
            i = j
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _join(base: str, path: str) -> str:
    if not path:
        return base
    if path.startswith("http://") or path.startswith("https://"):
        return path
    return base.rstrip("/") + "/" + path.lstrip("/")


def _rows_of(body: Any, source: str) -> List[Dict[str, Any]]:
    if isinstance(body, list):
        return body
    if isinstance(body, dict):
        arrays = [v for v in body.values() if isinstance(v, list)]
        if len(arrays) == 1:
            return arrays[0]
        if not arrays:
            raise ValueError(f'source "{source}": REST response is a JSON object with no array property')
        raise ValueError(f'source "{source}": REST response is a JSON object with more than one array property; return the array directly or narrow it to one')
    raise ValueError(f'source "{source}": REST response is {type(body).__name__}, not a JSON array')


Connection = Union[str, Callable[[str, Mapping[str, Any]], List[Dict[str, Any]]]]


class RestProvider:
    """``RestProvider({"name": base_url_or_function, ...})`` — pass the instance as ``data_source``."""

    def __init__(self, connections: Mapping[str, Connection]) -> None:
        if not connections:
            raise ValueError("RestProvider needs at least one connection")
        self._conns: Dict[str, Connection] = dict(connections)

    def __call__(self, ds: Dict[str, Any], params: Dict[str, Any]) -> List[Dict[str, Any]]:
        if ds.get("type") != "rest":
            raise ValueError('RestProvider handles only "rest" sources, not "%s" (source "%s")' % (ds.get("type"), ds.get("name")))
        key = ds.get("connection") or next(iter(self._conns))
        if key not in self._conns:
            raise ValueError('connection "%s" is not registered (source "%s"); registered: %s' % (key, ds.get("name"), ", ".join(self._conns)))
        query = ds.get("query")
        if not query:
            raise ValueError('source "%s" has no query' % ds.get("name"))
        path = substitute(query, params)
        conn = self._conns[key]
        if callable(conn):
            body = conn(path, params)
        else:
            url = _join(conn, path)
            try:
                with urllib.request.urlopen(url) as resp:  # noqa: S310 - the whole point of this provider
                    body = _json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                raise ValueError("GET %s: HTTP %d" % (url, e.code)) from e
            except _json.JSONDecodeError as e:
                raise ValueError("GET %s: bad JSON body" % url) from e
        return _rows_of(body, ds.get("name"))
