"""
Ready-made ``data_source`` for ``graphql`` sources: a POST of ``{"query": ..., "variables": ...}`` to a
GraphQL endpoint (stdlib only).

    from reportdesigner import ReportEngine, GraphqlProvider
    gql = GraphqlProvider({"main": "https://api.example.com/graphql"})
    ReportEngine(data_source=gql)

The report's ``connection`` names a registry entry (empty -> the first one). ``query`` is the GraphQL
query text itself (not a URL). Report parameters are sent as GraphQL ``variables``, matched by name — the
query declares which ones it wants (``query($Region: String) { ... }``); parameters the query doesn't
reference are simply ignored by the server. The response must be ``{"data": {...}}`` with no (or an empty)
top-level ``errors`` array; ``data`` must have exactly one field (the query's result), which must be an
array, or an object with exactly one array-valued property (one level deep, for Relay-style
``{"people": {"nodes": [...]}}`` wrappers).

A connection may instead be a function ``(body) -> response`` for full control (auth headers, a mock in
tests, ...); ``body`` is ``{"query": ..., "variables": ...}`` and the function must return the parsed JSON
response.
"""
from __future__ import annotations

import json as _json
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Mapping, Union

__all__ = ["GraphqlProvider"]


def _unwrap_rows(value: Any, source: str) -> List[Dict[str, Any]]:
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        arrays = [v for v in value.values() if isinstance(v, list)]
        if len(arrays) == 1:
            return arrays[0]
        if not arrays:
            raise ValueError(f'source "{source}": GraphQL query result has no array property')
        raise ValueError(f'source "{source}": GraphQL query result has more than one array property; narrow the query to one list field')
    raise ValueError(f'source "{source}": GraphQL query result is {type(value).__name__}, not a list')


def _data_of(body: Any, source: str) -> List[Dict[str, Any]]:
    if not isinstance(body, dict):
        raise ValueError(f'source "{source}": GraphQL response is {type(body).__name__}, not a JSON object')
    errors = body.get("errors")
    if isinstance(errors, list) and errors:
        first = errors[0].get("message", "(no message)") if isinstance(errors[0], dict) else "(no message)"
        raise ValueError(f'source "{source}": GraphQL errors ({len(errors)}): {first}')
    if "data" not in body:
        raise ValueError(f'source "{source}": GraphQL response has no "data"')
    data = body["data"]
    if data is None:
        raise ValueError(f'source "{source}": GraphQL response\'s "data" is null')
    if not isinstance(data, dict):
        raise ValueError(f'source "{source}": GraphQL response\'s "data" is {type(data).__name__}, not a JSON object')
    if len(data) != 1:
        raise ValueError(f'source "{source}": GraphQL response\'s "data" must have exactly one field (the query\'s result), has {len(data)}')
    (value,) = data.values()
    return _unwrap_rows(value, source)


Connection = Union[str, Callable[[Dict[str, Any]], Dict[str, Any]]]


class GraphqlProvider:
    """``GraphqlProvider({"name": endpoint_url_or_function, ...})`` — pass the instance as ``data_source``."""

    def __init__(self, connections: Mapping[str, Connection]) -> None:
        if not connections:
            raise ValueError("GraphqlProvider needs at least one connection")
        self._conns: Dict[str, Connection] = dict(connections)

    def __call__(self, ds: Dict[str, Any], params: Dict[str, Any]) -> List[Dict[str, Any]]:
        if ds.get("type") != "graphql":
            raise ValueError('GraphqlProvider handles only "graphql" sources, not "%s" (source "%s")' % (ds.get("type"), ds.get("name")))
        key = ds.get("connection") or next(iter(self._conns))
        if key not in self._conns:
            raise ValueError('connection "%s" is not registered (source "%s"); registered: %s' % (key, ds.get("name"), ", ".join(self._conns)))
        query = ds.get("query")
        if not query:
            raise ValueError('source "%s" has no query' % ds.get("name"))
        body = {"query": query, "variables": params}
        conn = self._conns[key]
        if callable(conn):
            response = conn(body)
        else:
            data = _json.dumps(body).encode("utf-8")
            req = urllib.request.Request(conn, data=data, headers={"Content-Type": "application/json"}, method="POST")
            try:
                with urllib.request.urlopen(req) as resp:  # noqa: S310 - the whole point of this provider
                    response = _json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                raise ValueError("POST %s: HTTP %d" % (conn, e.code)) from e
            except _json.JSONDecodeError as e:
                raise ValueError("POST %s: bad JSON body" % conn) from e
        return _data_of(response, ds.get("name"))
