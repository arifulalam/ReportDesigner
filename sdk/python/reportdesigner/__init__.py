"""ReportDesigner for Python — thin ctypes wrapper over the native C ABI (rdnext.h, ABI v1). No dependencies."""
from __future__ import annotations

import ctypes as C
import datetime as _dt
import json
import os
import platform
import struct
import sys
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Union

from .sql import SqlProvider, bind_named  # noqa: E402
from .rest import RestProvider, substitute  # noqa: E402
from .graphql import GraphqlProvider  # noqa: E402

__all__ = ["ReportEngine", "ReportError", "SqlProvider", "bind_named", "RestProvider", "substitute", "GraphqlProvider", "features_used", "native_version"]
_ABI = 1


class ReportError(Exception):
    """The engine rejected the request (bad report, missing data, licence, data source failure)."""


class _Buf(C.Structure):
    _fields_ = [("data", C.c_void_p), ("len", C.c_size_t)]


_DataCb = C.CFUNCTYPE(C.c_int, C.c_void_p, C.c_char_p, C.c_char_p, C.c_void_p)


def _find_library() -> str:
    if os.environ.get("RDNEXT_LIB"):
        return os.environ["RDNEXT_LIB"]
    name = {"win32": "rdnext.dll", "darwin": "librdnext.dylib"}.get(sys.platform, "librdnext.so")
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64", "i686": "x86", "x86": "x86"}.get(platform.machine().lower(), platform.machine().lower())
    if sys.platform == "win32" and struct.calcsize("P") == 4:
        arch = "x86"  # 32-bit Python on 64-bit Windows still reports machine() == AMD64
    here = Path(__file__).resolve().parent
    for p in (here / "native" / f"{sys.platform}-{arch}" / name, here / "native" / name,
              here.parent.parent.parent / "target" / "release" / name):
        if p.exists():
            return str(p)
    return name  # normal library search path


_lib = C.CDLL(_find_library())
_lib.rd_abi_version.restype = C.c_uint32
_lib.rd_version.restype = C.c_char_p
_lib.rd_engine_new.restype = C.c_void_p
_lib.rd_engine_free.argtypes = [C.c_void_p]
_lib.rd_add_font.argtypes = [C.c_void_p, C.c_char_p, C.c_size_t, C.c_char_p, C.POINTER(_Buf)]
_lib.rd_render.argtypes = [C.c_void_p, C.c_char_p, C.c_int, _DataCb, C.c_void_p, C.POINTER(_Buf)]
_lib.rd_features_used.argtypes = [C.c_char_p, C.c_char_p, C.POINTER(_Buf)]
_lib.rd_sink_write.argtypes = [C.c_void_p, C.c_char_p, C.c_size_t]
_lib.rd_buffer_free.argtypes = [C.POINTER(_Buf)]
if _lib.rd_abi_version() != _ABI:
    raise ImportError(f"rdnext native library ABI {_lib.rd_abi_version()} does not match this package (expects {_ABI})")


def native_version() -> str:
    return _lib.rd_version().decode()


def _take(buf: _Buf) -> bytes:
    try:
        return C.string_at(buf.data, buf.len) if buf.len else b""
    finally:
        _lib.rd_buffer_free(C.byref(buf))


def _check(rc: int, buf: _Buf) -> bytes:
    data = _take(buf)
    if rc != 0:
        raise ReportError(data.decode("utf-8", "replace"))
    return data


def _json_default(o: Any) -> Any:
    if isinstance(o, _dt.datetime):
        if o.tzinfo is not None:
            o = o.astimezone(_dt.timezone.utc).replace(tzinfo=None)
        return o.isoformat(timespec="milliseconds") + "Z"
    if isinstance(o, _dt.date):
        return o.isoformat() + "T00:00:00.000Z"
    if hasattr(o, "__float__"):  # Decimal, numpy scalars
        return float(o)
    if isinstance(o, (bytes, bytearray)):
        import base64
        return base64.b64encode(bytes(o)).decode()
    return str(o)


def _dumps(o: Any) -> str:
    return json.dumps(o, default=_json_default, ensure_ascii=False)


def features_used(report: Union[str, Mapping[str, Any]], tier: Optional[str] = None) -> Dict[str, Any]:
    """`{"used": [...], "unlicensed": [{"feature", "tier"}]}` for a report definition (dict or JSON string)."""
    out = _Buf()
    rc = _lib.rd_features_used((report if isinstance(report, str) else _dumps(report)).encode(), tier.encode() if tier else None, C.byref(out))
    return json.loads(_check(rc, out))


DataSource = Callable[[Dict[str, Any], Dict[str, Any]], List[Dict[str, Any]]]


class ReportEngine:
    """
    One per process; reuse it. Rendering is thread-safe (the GIL is released during the native call).

    `data_source(ds, params) -> rows` supplies rows for sql/rest sources: `ds` is the source definition,
    `params` the report parameters in effect (dates as ISO strings). Return a list of dicts or raise.
    """

    def __init__(self, data_source: Optional[DataSource] = None) -> None:
        self._h = _lib.rd_engine_new()
        self.data_source = data_source

    def add_font(self, font_bytes: bytes, family: Optional[str] = None) -> None:
        """Register a TrueType/OpenType font for embedding (Bengali, Arabic, ...)."""
        out = _Buf()
        _check(_lib.rd_add_font(self._handle(), font_bytes, len(font_bytes), family.encode() if family else None, C.byref(out)), out)

    def render_html(self, report: Union[str, Mapping[str, Any]], **options: Any) -> str:
        return self._render(report, 0, options).decode("utf-8")

    def render_pdf(self, report: Union[str, Mapping[str, Any]], **options: Any) -> bytes:
        return self._render(report, 1, options)

    def render_xlsx(self, report: Union[str, Mapping[str, Any]], **options: Any) -> bytes:
        """Excel workbook (.xlsx) bytes."""
        return self._render(report, 2, options)

    def render_docx(self, report: Union[str, Mapping[str, Any]], **options: Any) -> bytes:
        """Word document (.docx) bytes."""
        return self._render(report, 3, options)

    def render_escpos(self, report: Union[str, Mapping[str, Any]], **options: Any) -> bytes:
        """ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer unchanged)."""
        return self._render(report, 5, options)

    def render_zpl(self, report: Union[str, Mapping[str, Any]], **options: Any) -> bytes:
        """Zebra ZPL II bytes for a label printer (one ^XA...^XZ block per page)."""
        return self._render(report, 7, options)

    def render_epl(self, report: Union[str, Mapping[str, Any]], **options: Any) -> bytes:
        """Eltron/Zebra EPL2 bytes for a label printer (one N...P1 block per page)."""
        return self._render(report, 8, options)

    def parameter_options(self, report: Union[str, Mapping[str, Any]], parameter: str, **options: Any) -> List[Dict[str, Any]]:
        """The value list of a query-backed or cascading parameter; `parameters=` holds the values chosen so far."""
        return json.loads(self._render(report, 6, {**options, "parameter": parameter}).decode("utf-8"))

    def render_csv(self, report: Union[str, Mapping[str, Any]], **options: Any) -> str:
        """CSV text (UTF-8, starts with a byte-order mark; numbers raw, dates ISO-8601)."""
        return self._render(report, 4, options).decode("utf-8")

    def render(self, request: Mapping[str, Any], fmt: str = "html") -> Union[str, bytes]:
        """Render a full request dict (`report`, `parameters`, `data`, `subreports`, `now`, `tier`, `grants`).
        `fmt` is "html" or "csv" (str), or "pdf", "xlsx", "docx", "escpos" (bytes)."""
        req = dict(request)
        report = req.pop("report")
        if fmt not in ("html", "pdf", "xlsx", "docx", "csv", "escpos", "zpl", "epl"):
            raise ValueError(f"unknown format {fmt!r}")
        return {"html": self.render_html, "pdf": self.render_pdf, "xlsx": self.render_xlsx, "docx": self.render_docx, "csv": self.render_csv, "escpos": self.render_escpos, "zpl": self.render_zpl, "epl": self.render_epl}[fmt](report, **req)

    def close(self) -> None:
        h, self._h = self._h, None
        if h:
            _lib.rd_engine_free(h)

    def __enter__(self) -> "ReportEngine":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass

    def _handle(self) -> int:
        if not self._h:
            raise ReportError("engine is closed")
        return self._h

    def _render(self, report: Union[str, Mapping[str, Any]], fmt: int, options: Dict[str, Any]) -> bytes:
        req: Dict[str, Any] = {"report": json.loads(report) if isinstance(report, str) else report}
        for k in ("parameters", "data", "tier", "grants", "parameter"):
            if options.get(k) is not None:
                req[k] = options[k]
        if options.get("subreports"):
            req["subreports"] = {k: json.loads(v) if isinstance(v, str) else v for k, v in options["subreports"].items()}
        req["now"] = options.get("now") or _dt.datetime.now(_dt.timezone.utc)
        provider = self.data_source

        def on_data(_user, ds_json, params_json, sink):  # never raise into native code
            try:
                rows = provider(json.loads(ds_json), json.loads(params_json))  # type: ignore[misc]
                payload = _dumps(list(rows)).encode("utf-8")
                _lib.rd_sink_write(sink, payload, len(payload))
                return 0
            except BaseException as e:  # noqa: BLE001
                msg = str(e).encode("utf-8", "replace")
                _lib.rd_sink_write(sink, msg, len(msg))
                return 1

        cb = _DataCb(on_data) if provider else _DataCb()  # a NULL function pointer when there is no provider
        out = _Buf()
        rc = _lib.rd_render(self._handle(), _dumps(req).encode("utf-8"), fmt, cb, None, C.byref(out))
        return _check(rc, out)
