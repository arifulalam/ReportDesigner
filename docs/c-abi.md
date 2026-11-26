# Any other language: the C ABI

Every SDK is a thin wrapper over one C library, `rdnext` (`rdnext.dll`, `librdnext.so`, `librdnext.dylib`) and one header,
[`crates/rdnext-capi/include/rdnext.h`](../crates/rdnext-capi/include/rdnext.h). If your language can call C, you can use
ReportDesigner without waiting for an SDK. The ABI is versioned (`RD_ABI_VERSION`, currently 1) and only grows in
compatible ways.

Get the library from the SDK packages (`runtimes/<rid>/native` in the NuGet package, `native/` in the npm package and Python
wheel, the Java jar) or from the GitHub release (`native-*` artifacts), or build it: `cargo build --release -p rdnext-capi`.

## The whole API

```c
uint32_t rd_abi_version(void);                    // must equal RD_ABI_VERSION
const char *rd_version(void);                     // static string, do not free
RdEngine *rd_engine_new(void);
void      rd_engine_free(RdEngine *);
int rd_add_font(RdEngine *, const uint8_t *data, size_t len, const char *family /* or NULL */, RdBuffer *out);
int rd_render(RdEngine *, const char *request_json, int format, RdDataCallback cb /* or NULL */, void *user, RdBuffer *out);
int rd_features_used(const char *report_json, const char *tier /* or NULL */, RdBuffer *out);
void rd_sink_write(RdSink *, const uint8_t *data, size_t len);      // inside the data callback
void rd_buffer_free(RdBuffer *);
```
- `RdBuffer` is `{ uint8_t *data; size_t len; }`. On success `out` holds the result (UTF-8 HTML, or the bytes of the PDF/XLSX/DOCX);
  **always** free it with `rd_buffer_free`.
- Return code `0` is success; `1` engine error, `2` internal error, `3` invalid argument. On non-zero, `out` holds a UTF-8
  message (not NUL-terminated; use `len`) which you also free.
- Formats: `RD_FORMAT_HTML 0`, `RD_FORMAT_PDF 1`, `RD_FORMAT_XLSX 2`, `RD_FORMAT_DOCX 3`.
- Strings in and out are UTF-8. The request is the JSON document described in [Concepts](concepts.md).
- Rendering is thread-safe on one engine; do not call `rd_add_font` while a render is running.
- **Data callback** (for `sql`/`rest` sources): `int cb(void *user, const char *datasource_json, const char *params_json, RdSink *sink)`.
  Write a JSON array of row objects with `rd_sink_write` and return `0`, or write an error message and return non-zero.
  Never let an exception or `longjmp` cross it. Without a callback, supply data in the request's `data`.

## Verified examples

These render the golden invoice and the output is **byte-identical** to the PDF from the .NET/Node/Python/Java/PHP/Rust SDKs.
Run from `docs/examples/c-abi`, after `cargo build --release -p rdnext-capi`.

| Language | File | Run |
|---|---|---|
| C++ | [`cpp/render.cpp`](examples/c-abi/cpp/render.cpp) | `g++ render.cpp -I<include> -L<lib dir> -lrdnext -o render && ./render request.json out.pdf` |
| Go (cgo) | [`go/main.go`](examples/c-abi/go/main.go) | `CGO_CFLAGS=-I<include> CGO_LDFLAGS=-L<lib dir> go run . request.json out.pdf` |
| Ruby (fiddle, stdlib) | [`ruby/render.rb`](examples/c-abi/ruby/render.rb) | `RDNEXT_LIB=<lib> ruby render.rb request.json out.pdf` |

Add the library directory to `LD_LIBRARY_PATH` (Linux), `DYLD_LIBRARY_PATH` (macOS) or `PATH` (Windows), or put the library next
to the executable.

## Sketches for other languages (not executed here)

The calls are the same everywhere; only the FFI spelling differs. Treat these as starting points.

**Dart / Flutter** (`dart:ffi`; desktop and mobile need the library built for that platform. Android/iOS libraries are not
shipped yet, so on mobile render on a server):

```dart
import 'dart:ffi'; import 'dart:io'; import 'package:ffi/ffi.dart';

final class RdBuffer extends Struct { external Pointer<Uint8> data; @IntPtr() external int len; }
final lib = DynamicLibrary.open(Platform.isWindows ? 'rdnext.dll' : Platform.isMacOS ? 'librdnext.dylib' : 'librdnext.so');
final engineNew = lib.lookupFunction<Pointer Function(), Pointer Function()>('rd_engine_new');
final render = lib.lookupFunction<
    Int32 Function(Pointer, Pointer<Utf8>, Int32, Pointer, Pointer, Pointer<RdBuffer>),
    int Function(Pointer, Pointer<Utf8>, int, Pointer, Pointer, Pointer<RdBuffer>)>('rd_render');
final bufferFree = lib.lookupFunction<Void Function(Pointer<RdBuffer>), void Function(Pointer<RdBuffer>)>('rd_buffer_free');

Uint8List renderPdf(Pointer engine, String requestJson) {
  final req = requestJson.toNativeUtf8(); final out = calloc<RdBuffer>();
  try {
    final rc = render(engine, req, 1, nullptr, nullptr, out);
    final bytes = Uint8List.fromList(out.ref.data.asTypedList(out.ref.len));
    if (rc != 0) throw Exception(utf8.decode(bytes));
    return bytes;
  } finally { bufferFree(out); calloc.free(out); calloc.free(req); }
}
```

**Swift** (macOS/Linux): add `rdnext.h` to a module map or bridging header, link `librdnext`, then call
`rd_engine_new()`, `request.withCString { rd_render(engine, $0, 1, nil, nil, &buf) }`, copy `Data(bytes: buf.data, count: buf.len)`,
`rd_buffer_free(&buf)`.

**Delphi / Lazarus**: declare the functions with `external 'rdnext.dll' name 'rd_render'` and `cdecl`; `RdBuffer` is
`record data: PByte; len: NativeUInt; end;`; pass `UTF8String` requests with `PAnsiChar`.

**Lua, Zig, Nim, Crystal, V, Odin ...**: same calls through the language's C FFI. **Excel/VBA, PowerShell, Access**: use the .NET SDK.

## Writing a full binding

See [Adding a language](adding-a-language.md) for what a proper SDK must do (packaging, tests, conformance) beyond the raw calls.
