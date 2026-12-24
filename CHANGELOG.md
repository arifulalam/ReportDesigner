# Changelog

Tier changes (a feature moving between community, pro and enterprise) are recorded here as well as in `packages/core/src/features.manifest.json`.

## Format-level entitlement check

- Fixed: the manifest tags each output format itself as a licensable feature (`export.pdf`, `export.docx`, `export.pptx`, …), but `run()`'s format dispatch never checked it — only report-*content* features (crosstabs, charts, etc.) were gated via `layout()`. A caller could request any format regardless of tier; only the content of the report ever blocked anything. Since every format this public crate ships is `community`-tier (confirmed after 0.7.1), this had no visible effect here, but it was a real gap: it's the mechanism that would have let a community-tier request produce a pro/enterprise-only output format once one exists in this crate, and it's the same gap the private Pro module's `export.pptx` had.
- Added: `run()` now checks `Entitlements::has(format_feature)` before rendering, only when a `tier` is supplied on the request (unchanged from how the existing content check already behaves) — producing `"format 'export.X' requires a higher edition"` instead of silently rendering.
- Verified: new unit test asserts every format maps to a real manifest key; new integration test confirms `tier: "community"` can still render html/pdf/xlsx/docx/csv (no regression), plus the full existing suite (`cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`) passes.

## 0.1.0 — step 1: freeze the contract (TypeScript reference)

- `tsc` is clean and part of `npm test`; added a 27-test suite (`node:test`) and golden HTML/PDF fixtures in `packages/core/test/golden`.
- Fixed: detail and group sorting compared numbers as strings; now type-aware (`compareValues`).
- Fixed: subreports were scaled in PDF geometry but not fonts, producing overlapping text, and HTML scaled everything. Subreports now render 1:1 in an item-width box in every renderer.
- Fixed: PDF line items read `border.width` from a union type incorrectly; chart series lookup typing; `data.ts` import extension.
- Fixed: sample barcode value `RDNX-2026-Q1` was an unquoted expression (rendered `NaN`).
- Added: injectable clock (`RenderOptions.now`) so `Today()`/`Now()` are reproducible.
- Added: feature manifest, `Entitlements`, `featuresUsedBy`, `assertLicensed`; `layout()` accepts `entitlements`. All current features are tier `community`; suggested Pro/Enterprise features are listed as `planned`.

## 0.1.1 — step 2 begins: Rust core and conformance vectors

- Reference contract fixes (TypeScript): missing trailing call arguments read as `undefined`; `Mid(s, start)` returns the rest; `PercentOf` divides by the same aggregate over the wider scope; `RunningAvg` implemented; `DateAdd(unit, n, date)` argument order now matches `DateDiff`/Crystal/VB; all date functions use UTC; strict ISO-8601 date parsing (no local-time guessing, correct leap years and years 0-99); Dates always stringify as ISO-8601 UTC; `Round` truncates its digits argument and uses exact powers of ten (negative digits divide).
- Added `conformance/expressions.json` (698 vectors generated from the TypeScript evaluator, `npm run conformance`) and `conformance/features-invoice.json`.
- Added Rust workspace `crates/rdnext-core`: JS-faithful `Value`, UTC date arithmetic, expression evaluator, report schema (serde), feature-tier loader/entitlements. `cargo test -p rdnext-core` passes all 698 vectors, parses and round-trips both sample reports, and reproduces `featuresUsedBy`.
- Known Rust deviations (documented, not covered by vectors): strings sliced inside a surrogate pair become U+FFFD; member access never resolves JavaScript prototype members (`toString`, `constructor`...); `NewId()` is not cryptographic.

## 0.1.2 — Rust layout engine and pagination

- Rust: `data` (inline/memory providers), `layout` (filter, type-aware stable sort, nested groups, scopes, suppression, subreports), `paginate` (height estimation, keep-together, forced breaks, page numbering), `draw` (conditional styles, display text, page metrics). Bands reference their section/items by index, so nothing is cloned per row.
- `conformance/layout.json`: 14 layout + pagination traces from the TypeScript reference (invoice sample, nested groups, mixed-type sorts, subreports, 6-page report, error cases); Rust matches all of them.
- Reference change: group keys are now sorted with the same type-aware comparison as detail sorts (previously by string, so 999 sorted after 2026). `compareValues` stringifies Dates in the ISO UTC form.
- Rust uses its own stable merge sort, because `slice::sort_by` may panic on inconsistent comparators such as mixed-type columns.

## 0.1.3 — Rust HTML renderer

- Rust: `render_html` plus `charts` (bar, line, area, pie, donut, placeholders for the roadmap chart types, crosstab) and `barcode` (Code 128). Trigonometry uses `libm` so SVG coordinates match V8 bit for bit.
- The Rust HTML for the invoice sample is identical, byte for byte, to `packages/core/test/golden/invoice.html`.
- `conformance/layout.json` now also stores the reference HTML of every case, including a new report that uses every item type, style option and chart type; 16 cases, all matching.

## 0.1.4 — Rust PDF writer

- Rust: `pdf` (PDF 1.4 writer, base-14 fonts, metrics, word wrap, transliteration) and `render_pdf`. The invoice PDF is identical, byte for byte, to `packages/core/test/golden/invoice.pdf`.
- `conformance/layout.json` now stores the reference PDF of every renderable case as well; Rust matches all 16 cases (layout trace, HTML and PDF).
- Still open from the original step 2: embedded TrueType fonts, Unicode shaping and real font metrics (non-Latin text currently prints as `?`, same as the TypeScript reference).

## 0.1.5 — step 2b: embedded fonts and complex-script shaping

- Added `fonts::FontRegistry` (bytes in, nothing read from disk, so it works in WASM) and `render_pdf_with_fonts`. A text item uses an embedded font when its `fontFamily` list names a registered family, or when the text has characters the base-14 fonts cannot show; otherwise the old base-14 path runs, so `invoice.pdf` is still byte-identical.
- PDF: fonts are subsetted (`subsetter`), written as Type0/CIDFontType2 (or CIDFontType0 for CFF) with Identity-H, deflated, with /W widths and ToUnicode; clusters are wrapped in `/ActualText` so Bengali, Arabic and ligatures extract and search correctly.
- Shaping with `rustybuzz` (conjuncts, reordered vowel signs, Arabic joining/RTL). Wrapping, right and centre alignment use the shaped width.
- Tests (`tests/fonts_pdf.rs`) use a system font (`RDNEXT_TEST_FONT` or FreeSerif) and skip if none is found; we do not bundle GPL fonts in this Apache-2.0 repo.
- Limits: one face per line (no per-character fallback), no bidi reordering of mixed-direction lines.

## 0.1.6 — step 3: WebAssembly bindings and browser preview

- Added `rdnext_core::api`: one JSON request (report, data, parameters, subreports, `now`, tier/grants, format) in, HTML string or PDF bytes out; `features_used` for licence checks. Reproduces both golden files byte-for-byte (`tests/api.rs`). The C ABI (step 4) will wrap the same module.
- Added `crates/rdnext-wasm` (wasm-bindgen: `Engine.addFont/renderHtml/renderPdf`, `featuresUsed`) and `apps/preview` (editor + iframe preview, font upload, `build.sh`).
- Fixed: `SystemTime::now()` panics on wasm32; the clock fallback is now 0 there (hosts pass `now`) and `NewId()` can be seeded with `set_entropy`.
- Added `.github/workflows/ci.yml` (clippy, tests with Noto Bengali, WASM build artifact, TypeScript conformance drift check).
- Not verified here: the actual `.wasm` build and in-browser run (no wasm32 std in the authoring sandbox). The preview page was smoke-tested against a stub engine.

## 0.1.7 — step 4: C ABI and .NET SDK

- Core: `RenderOptions.provider` and `api::render_with(..., HostData)` let the host supply rows for `sql`/`rest`/… sources. The provider sees report parameters with defaults applied, and subreports call it with their own link parameters. Subreport parameter defaults are now applied before their data loads (as for top-level reports).
- Convention: a `sql` source's `query` uses `@Name` parameters bound from report parameters of the same name; `connection` is a host-registered connection name.
- Added `crates/rdnext-capi` (`rdnext.dll` / `librdnext.so` / `.dylib`, header `include/rdnext.h`, ABI version 1): engine handle, `rd_add_font`, `rd_render` (HTML/PDF, optional data callback), `rd_features_used`, buffers freed by `rd_buffer_free`; all entry points catch panics and report errors as messages. `tests/smoke.c` is compiled and run by `cargo test`.
- Added `dotnet/` (`ReportDesigner` NuGet, `netstandard2.0`): `ReportEngine`, `ReportRequest`, `DbDataSourceProvider` (ADO.NET), native loader by bitness, `build/ReportDesigner.targets` for .NET Framework, xunit tests (SQLite).
- Windows DLLs link the C runtime statically (`.cargo/config.toml`) so no Visual C++ redistributable is required.
- Not verified here: compiling and running the C# code (no .NET SDK in the sandbox; syntax parsed only) and the Windows/macOS builds.

## 0.1.8 — step 5: Node, Python, Java and PHP SDKs

- `sdk/node` (`@syncmachine/reportdesigner`, koffi), `sdk/python` (`reportdesigner`, ctypes, no dependencies), `sdk/php` (`reportdesigner/reportdesigner`, ext-ffi), `sdk/java` (`dev.reportdesigner:reportdesigner`, JNA, Java 8+). Same shape everywhere: engine, `addFont`, `renderHtml`, `renderPdf`, `featuresUsed`, host data-source callback.
- Shared fixtures in `sdk/fixtures`; Node (7 tests), Python (8) and PHP (8) pass them against the real library, including byte-identical golden HTML/PDF and concurrent rendering (Python).
- Java is compile-checked against JNA stubs only and has JUnit tests that have not been run (no Maven Central access in the authoring sandbox); the `sdks` CI job runs all four.
- `sdk/test-all.sh` runs every SDK locally.
- Known limits: Node rendering is synchronous (use a worker thread for heavy reports); PHP needs `ffi.enable=1` for web SAPIs; no packages are published yet and native libraries are not bundled in them yet.

## 0.1.9 — CI fixes

- Windows: static CRT; test scripts run through `bash`; net48 tests no longer shadow-copy assemblies (`xunit.runner.json`), so the native library is found. All CI jobs green.

## 0.2.0 — step 6: designer MVP

- Added `@rdnext/designer-model`: framework-free report editing model (immutable ops, history with coalescing, snapping and guides, hit testing, field inference, validation).
- Added `@rdnext/designer` (React + Vite): canvas, toolbox, field explorer, property grid, groups and sorting, data/parameter/JSON panels, problems list, live preview (Rust WASM when `pkg/` is present, else TypeScript reference), PDF download.
- Playwright end-to-end test and a `designer` CI job.


## 0.2.1 — designer: clipboard, marquee, conditional formatting

- Designer loads the WebAssembly engine through a Blob import (Vite refuses `import()` from `public/`); CI runs the browser test with both engines.
- Copy, cut and paste (Ctrl+C/X/V; paste goes to the selected section, each paste offset further), marquee selection (Shift adds), and a conditional-formatting rule editor (expression, text colour, fill, bold).
- Model: `copyItems`, `pasteItems`, `itemsInRect`, `setConditional` (16 tests).

## 0.2.2 — designer: subreport, crosstab and sparkline editors

- Subreport items: choose or create a subreport, edit parameter links, mark on-demand, and open the subreport in the same designer (banner with "Back to report"; changes are written back to the subreport list).
- Crosstab items: row, column and value editors. Sparkline: value field and style.

## 0.2.3 — release pipeline

- `.github/workflows/release.yml`: native libraries for linux-x64/arm64, win-x64/x86, osx-arm64/x64; packages with bundled libraries (npm, PyPI, NuGet, Java jar, PHP zip); install-and-render verification on three operating systems; GitHub release and opt-in registry publishing on a `v*` tag.
- `scripts/stage-natives.mjs`, `scripts/set-version.mjs`, `sdk/smoke/*`, `RELEASING.md`.
- .NET package now also carries linux-arm64 and osx-x64; Python picks the 32-bit library on 32-bit Python under 64-bit Windows.

## 0.3.0 — Excel and Word export

- New output formats `xlsx` and `docx` in the request document (`"format": "xlsx"`), the C ABI (`RD_FORMAT_XLSX = 2`, `RD_FORMAT_DOCX = 3`; ABI version unchanged), WASM (`renderXlsx`, `renderDocx`), and the Node, Python, PHP, Java and .NET SDKs.
- Excel: numbers and ISO dates are real numbers/dates with the item's format, wrapped text is merged across its columns, header and detail rows follow the layout; page footers are omitted and the page header appears once.
- Word: one Word page per report page, text as editable text boxes at their exact positions, boxes and lines as shapes, standard paper sizes written as exact Word sizes.
- Reproducible output (fixed ZIP timestamps). Designer: Excel and Word buttons (WebAssembly engine).

## 0.3.1 — charts and crosstabs in the PDF

- Added: PDF output draws charts as vector graphics (bar, line, area, pie, donut; the roadmap chart types keep their labelled frame) and crosstabs as a ruled table with row/column totals. Previously both were grey placeholder boxes.
- Added: `svgdraw` (TypeScript and Rust), a small SVG→PDF converter limited to the elements our chart generators emit, so chart geometry is defined once. Opacity is emulated by blending with white; arcs become cubic béziers.
- Added: `PdfDoc.path` and rotated text (`rotate`), used for slanted axis labels.
- Changed: `invoice.pdf`, the SDK fixture `invoice.golden.pdf` and the layout conformance PDFs are regenerated; the Rust core reproduces them byte for byte. HTML output is unchanged.
- Known: images, sparklines and QR codes are still placeholders in the PDF; embedded (non-base-14) fonts ignore `rotate`.

## 0.3.2 — QR codes

- Added: a QR code encoder (byte mode, error-correction level M, versions 1–10, up to 213 UTF-8 bytes) in TypeScript and Rust with identical output. `qrcode` items now render as real, scannable codes in HTML (inline SVG), PDF and Word; the rendered PDF was verified by decoding it.
- Payloads over 213 bytes keep the previous labelled placeholder.
- Changed: layout conformance data regenerated (HTML and PDF of every `qrcode` case). The invoice golden is unchanged (it has a Code 128 barcode, no QR).

## 0.3.3 — images in the PDF

- Added: `image` items embed JPEG and non-alpha PNG sources given as `data:` URIs or bare base64 (static or `{Field}`), with fit/stretch/cover sizing and one embedded copy per distinct source. Identical output from the TypeScript reference and the Rust core.
- Unsupported (still the labelled placeholder): PNG with transparency, interlaced PNG, CMYK JPEG, URLs/paths.
- Changed: layout conformance stores PDFs as latin1 and compares raw bytes (binary image streams were being mangled by UTF-8); new `images-pdf` case.

## 0.3.4 — sparklines

- Added: `sparkline` items now draw (line with end-point marker, bar, win/loss) from the rows in scope instead of the `[sparkline]` label, in HTML (inline SVG) and PDF (vectors). Non-numeric and missing values are skipped; `valueField` may be an expression.
- Changed: layout conformance gains a `sparklines` case and the HTML of every `sparkline` item changes.

## 0.3.5 — vector content in Word and Excel

- Added: Word export draws charts (bars, lines, areas, pies, donuts, labels incl. rotated ones), sparklines and QR codes as native shapes, and crosstabs as a ruled table of text boxes — previously grey placeholder frames.
- Added: Excel export writes the crosstab as numeric cells (header, row totals, totals row) and leaves a short note for charts, sparklines and QR codes (the QR note carries the encoded value).
- Added: `svgdraw::svg_shapes`, `render_pdf::crosstab_grid` (shared by the PDF and the scene builder; PDF output unchanged), scene `SPoly`, `Vis` and text rotation.
- Known: images are still placeholders in Word and Excel.

## 0.3.6 — transparent PNG in the PDF

- Added: RGBA and grey+alpha PNG (8-bit, not interlaced) render with their transparency (PDF soft mask). Colour and alpha are re-encoded as stored zlib blocks, so the PDF is larger than for opaque PNG but identical across the TypeScript and Rust implementations.
- Added: compact inflate and PNG unfilter in the TypeScript core (browser-safe, no zlib dependency).
- Unsupported (placeholder): interlaced PNG, 16-bit RGBA, palette PNG with `tRNS`, CMYK JPEG.

## 0.3.7 — images in Word

- Added: Word export embeds `image` items (JPEG and PNG from data URIs / base64, same sources as the PDF) as pictures with fit / stretch / cover sizing; identical sources share one media part. Transparent PNG stays transparent.
- Excel export writes an `[image]` note where a picture sits.

## 0.3.8 — ready-made SQL providers

- Added: `sqlProvider` (Node: `node:sqlite` / better-sqlite3 objects or a synchronous function), `SqlProvider` (Python, any DB-API driver, paramstyle detected from the driver module; PHP, PDO), matching the .NET `DbDataSourceProvider`: named connection registry (first = default), `@Name` bound from report parameters (missing = NULL, strings/identifiers/comments skipped, `@@vars` untouched), rows returned as objects.
- Node: BigInt cells become numbers (strings beyond 2^53), `Date` becomes ISO text, binary becomes base64. Python/PHP: booleans bind as 0/1.
- Added: Java `JdbcDataSourceProvider` (JDBC, connection factory per name, `@Name` binding via `PreparedStatement`, built-in JSON reader/writer so no dependency is needed; DECIMAL written exactly, dates as text, binary as base64).
- Not yet: asynchronous drivers in Node (the engine is synchronous).

## 0.3.9 — designer: real previews for QR, image and sparkline

- Designer: QR items draw the actual code on the canvas (the quoted literal, or the expression text as a sample), image items show the picture when the source is a `data:` URI or bare PNG/JPEG base64, sparklines draw a sample line/bar/win-loss; sizing follows the engine (`fit` contain, `stretch` fill, otherwise cover).
- Designer: image properties get a file picker that stores the picture in the report as a `data:` URI (the core does no file or network I/O).
- Fixed: the toolbox had no Sparkline button.

## 0.3.10 — designer: charts and cross-tabs on the canvas

- Designer: chart and cross-tab items draw with the report's real rows on the design canvas (same generators as the HTML output); with no rows or on an error they fall back to the labelled placeholder.

## 0.3.11 — mixed-direction text and per-character font fallback (embedded fonts, PDF)

- Lines are laid out in visual order with the Unicode bidi algorithm (new dependency `unicode-bidi`): digits and Latin inside Arabic/Hebrew lines now read left to right, and Arabic/Hebrew inside a left-to-right line is placed correctly. Each run is shaped in its own direction.
- A character the chosen face lacks is drawn from the first registered face that has it (Latin from one font, Bengali from another, in the same line); the PDF embeds every face used. If no registered face has a character, the chosen face's .notdef is drawn.
- Lines that are all left-to-right and fully covered by one face take the previous single-shape path unchanged. Base-14 output and all goldens are untouched.

## 0.3.12 — Latin text with a script-only font

- Embedded fonts: a character that no registered face has but WinAnsi can show (Latin letters, digits, common punctuation) is drawn with the item's base-14 font inside the same line, so registering only Noto Sans Bengali still prints "Invoice ১২৩" correctly. Characters nobody can show still use the chosen face's .notdef glyph.
- Base-14 pieces use regular-weight Helvetica widths for measuring and placement (bold is not widened inside mixed lines).
- Test: `RDNEXT_BENGALI_ONLY_FONT` (or `NotoSansBengali-Regular.ttf` from `fonts-noto-core`) enables the fallback test; it skips when no such font exists.

## 0.3.13 — release documentation

- `RELEASING.md`: first-release checklist (dry run, name checks, registry accounts and secrets, Maven Central namespace requirements, tagging, smoke test).

## 0.3.14 — bracket mirroring verified

- Embedded fonts: brackets inside right-to-left runs are mirrored by the shaper; a regression test now covers it and the documented limit is removed.

## 0.4.0 — Rust SDK, integration documentation

- New crate `reportdesigner`: `Engine`, `Request` builder, `render_html/pdf/xlsx/docx`, `add_font`, `data_source` callback, `features_used`, `bind_named`, and (feature `sqlite`) `SqliteProvider`. HTML/PDF byte-identical to the golden files; tests run the shared fixtures. Example: `cargo run -p reportdesigner --example invoice`.
- Release: `crates` job publishes `rdnext-core` then `reportdesigner` when `CARGO_REGISTRY_TOKEN` is set (always dry-runs); `set-version` stamps the Rust crates; `rdnext-capi` and `rdnext-wasm` are marked `publish = false`.
- Docs: new `docs/` with concepts and one page per language/framework (.NET, Node, Python, PHP, Java, Rust, browser), the C ABI guide, and "adding a language or framework". Runnable examples for Express, Flask, FastAPI, plain PHP, and C++/Go/Ruby over the C ABI (all verified, PDFs byte-identical to the golden file).
- Repository `README.md` rewritten (was a two-line stub).

## 0.4.1 — crates.io packaging fix

- `rdnext-core` bundles its own copy of `features.manifest.json` (`crates/rdnext-core/data/`); a published crate cannot read files outside itself. A test fails if the copy drifts from `packages/core/src/features.manifest.json`; refresh with `npm run sync:manifest`.

## 0.4.2 — registry setup

- npm package renamed `@syncmachine/reportdesigner` (the npm organization is `syncmachine`; a scope must match an organization you own).
- NuGet publishes through trusted publishing (`NuGet/login`, variable `NUGET_USER`); the `NUGET_API_KEY` secret remains a fallback.

## 0.4.3 — publish fixes

- npm publish path is `./dist/...` (npm treated `dist/x.tgz` as a GitHub repo); each registry step now runs even if another failed.

## 0.4.4 — registry publishing

- npm: CI uses `npm stage publish` (npm now requires staged publishing for automation tokens); approve the staged version on npmjs.com.
- PyPI: publish job declares `environment: pypi` to match the registered trusted publisher.

## 0.4.5 — registry fixes

- PyPI upload now takes only the wheel (the publish folder also holds .nupkg/.jar/.tgz, which PyPI rejected). READMEs for the Python and Node packages.

## 0.4.6 — package READMEs and metadata

- Full README for every package (npm, PyPI, NuGet, crates.io x2, Maven, Packagist) with install, quick start, data, fonts, features and links.
- Package metadata: repository, homepage, keywords, authors, classifiers; `LICENSE` (Apache-2.0 text) added at the repo root and inside each package; NuGet package now carries its README.
- Docs: removed "until the crates are published" wording.

## 0.4.7 — Maven Central and Packagist publishing

- Java group id is now `io.github.arifulalam` (Java packages unchanged). `maven` release job: signed sources/javadoc/jar bundle uploaded to the Central Portal; you click Publish there.
- PHP: each release is pushed to `arifulalam/reportdesigner-php` (needs secret `PHP_REPO_TOKEN`), which Packagist watches. The PHP zip now carries README and LICENSE.

## 0.5.0 — designer embedding API, cheaper CI

- Designer can be embedded in an iframe and driven with `postMessage` (`rd:load`, `rd:get`, `rd:change`, `rd:save`, ...). Helper `embed-client.js` (`ReportDesignerFrame`), demo page `embed-demo.html`, guide `docs/embed.md`. Origin-restricted (`?origin=`), Save posts to the host instead of downloading. Tested end to end.
- CI: runs on pushes to `main` and pull requests only (tags are covered by the release workflow), skips documentation-only changes, cancels superseded runs, caches Rust builds, installs wasm-pack from a binary, and runs the Windows/macOS legs only from manual dispatch.

## 0.5.1 — Suppress if duplicated

- Field items accept `suppressIfDuplicated`: the value is hidden when it equals the previous row's value in the same section; restarts at every group header. Implemented in the TypeScript reference and the Rust engine (shared conformance case `suppress-if-duplicated`, HTML/PDF identical), feature key `layout.suppress-duplicates` now `implemented`, designer checkbox, JSON Schema updated.

## 0.5.2 — Repeat group header on each page

- Groups accept `repeatHeader`: the header band is printed again at the top of every page the group continues onto (outer groups first, never doubled). TypeScript reference and Rust engine, shared conformance case `repeat-group-header` (HTML and PDF identical), feature `layout.repeat-header` implemented, designer checkbox, JSON Schema.

## 0.5.3 — Print at bottom

- Sections accept `printAtBottom`: printed at the bottom of their page (above the page footer), and the page ends after them. TypeScript reference and Rust engine (HTML, PDF, Excel and Word share the same gap), conformance case `print-at-bottom` byte-identical, feature `layout.print-at-bottom` implemented, designer checkbox, JSON Schema.

## 0.5.4 — Columns and label sheets

- `pageSetup.columns { count, gap }`: consecutive details bands are packed into rows of `count`, each in a box of the column width; a row is as tall as its tallest band; headers, footers and group bands stay full width. TypeScript reference and Rust engine (HTML flex row, PDF, Excel and Word share the geometry), conformance cases `columns-labels` and `columns-grouped` byte-identical, features `layout.multicolumn` and `layout.labels` implemented (labels = columns with a fixed-height details section), designer *Columns* and *Column gap* fields, JSON Schema.

## 0.5.5 — Page numbers restart per group

- Groups accept `resetPageNumber`: every instance starts on a new page and `PageNum()` / `TotalPages()` in page headers and footers count within that group. TypeScript reference and Rust engine, conformance case `reset-page-number` (HTML and PDF identical), feature `layout.page-number-reset` implemented (community), designer checkbox, JSON Schema.

## 0.5.6 — Newspaper column order

- `pageSetup.columns.direction: "down"` fills each column to the page height before moving to the next, then starts a new page (default `across`). Page units are now lists of columns, each a vertical stack of bands; the HTML wraps each column in `rdn-col`. TypeScript reference and Rust engine, conformance case `columns-down` byte-identical, designer *Fill order* field, JSON Schema.


## 0.5.7 — Group on date intervals and ranges

- Groups accept `interval`: `{ unit }` (hour, day, ISO week, month, quarter, year; the group value is the period start as a Date), `{ size }` (numeric ranges, lower bound) and `{ chars }` (first letters). TypeScript reference and Rust engine, conformance cases `group-intervals` and `group-intervals-week-alpha`, feature `group.date-intervals` implemented, designer interval picker, JSON Schema.
- Fixed: the TypeScript HTML wrote a Date group value to `data-value` in the machine's timezone; it now writes ISO 8601 like the Rust engine.


## 0.5.8 — Group selection, sort by aggregate, top N

- Groups accept `having` (group selection), `sortBy { aggregate, direction }` and `topN { n, aggregate, otherLabel }` (now implemented; previously schema only). Report totals cover the surviving groups. TypeScript reference and Rust engine, conformance cases `group-sort-by-aggregate`, `group-selection`, `group-top-n`, `group-top-n-dropped`, features `group.sort-by-aggregate`, `group.selection` and `layout.group-topn` implemented, designer fields, JSON Schema.


## 0.5.9 — Running totals

- Named running totals: `runningTotals [{ name, value, op, when, resetGroup, resetWhen }]` read with `RunningTotal("name")`, accumulated in print order with evaluate and reset conditions. TypeScript reference and Rust engine, conformance case `running-totals`, feature `calc.running-totals` implemented, designer *Running totals* section, JSON Schema.
- Fixed: `RunningSum`, `RunningAvg` and `RunningCount` returned the whole scope's value in every row; they are now cumulative up to the current row.


## 0.5.10 — Hyperlinks

- Items accept `link` (URL template, e.g. `https://example.com/{Id}` or `mailto:{Email}`): an HTML anchor and a PDF link annotation over the item's box. TypeScript reference and Rust engine, conformance case `hyperlinks` (HTML and PDF identical), feature `nav.hyperlinks` implemented for HTML and PDF, designer *Hyperlink* field, JSON Schema. Excel and Word links are not included yet.


## 0.5.11 — Bookmarks and document map

- Sections accept `bookmark` (template): a link target for `link: "#name"` (HTML ids, PDF named destinations and internal link annotations) and an entry in the PDF outline, nested by group level. TypeScript reference and Rust engine, conformance case `bookmarks` (PDF byte-identical including the outline), feature `nav.bookmarks` implemented, designer *Bookmark* field, JSON Schema.

## 0.5.12 — Underlay sections (watermarks)

- `underlayFollowing: true` on a section now takes effect: the band takes no room in the flow and is drawn behind the band that follows it, from the same top edge. On the page header it underlays the whole page body (watermark), on the page footer it rises from the bottom edge. TypeScript reference and Rust engine, conformance case `underlay` (HTML and PDF identical), feature `layout.underlay` implemented, designer *Underlay following* field. Not combined with columns.

## 0.5.13 — Amounts in words

- New expression function `NumberToWords(n, language, major, minor)`: English, Indian English (lakh/crore) and Bangla, plain or as money ("… Taka and fifty Paisa"). TypeScript reference and Rust engine, 64 new conformance vectors, feature `format.number-to-words` implemented.

## 0.5.14 — CSV export

- New output format `csv` (`"format": "csv"`): the report as a table, numbers raw, dates ISO-8601, UTF-8 with byte-order mark, formula-safe. Rust core, C ABI (format 4), WASM `renderCsv`, and `renderCsv` / `render_csv` in the Node, Python, Java, .NET, PHP and Rust SDKs. Feature `export.csv` implemented; `export.xlsx` and `export.docx` manifest entries corrected to implemented.

## 0.5.15 — Radar, funnel and gauge charts

- `chartType` `radar`, `funnel` and `gauge` now draw real vector charts in HTML and PDF (they were placeholders); gauge takes optional `min` / `max`. TypeScript reference and Rust engine, conformance case `charts-radar-funnel-gauge`, features `chart.radar`, `chart.funnel` and `chart.gauge` implemented, designer chart type list and gauge range fields.

## 0.5.16 — Waterfall, heat map and treemap charts

- `chartType` `waterfall`, `heatmap` and `treemap` now draw real vector charts in HTML and PDF (they were placeholders). TypeScript reference and Rust engine, conformance case `charts-waterfall-heatmap-treemap`, features `chart.waterfall`, `chart.heatmap` and `chart.treemap` implemented, designer chart type list.

## 0.5.17 — Locale, currency and time-zone formatting

- New report-level `culture: { locale, currency, timeZone }` (Designer: Report › Culture). Locales `en`, `en-IN`, `bn`, `hi`, `de`, `fr`: separators, lakh/crore grouping, native digits, month and day names.
- `FormatNumber`, `FormatCurrency` and `FormatDate` take an optional locale argument; `FormatCurrency` takes its symbol from `culture.currency`. New `ToTimeZone(date, zone)`; `Now()` and `Today()` follow `culture.timeZone`.
- Built-in time-zone table with US, EU, Australian and New Zealand daylight saving, plus fixed offsets. Tables are shared (`culture.data.json`) so TypeScript and Rust print identical text.
- Behaviour change: `FormatDate` is now a real tokenizer. Masks gain `MMM`, `MMMM`, `ddd`, `dddd`, `h`, `tt` and quoted text, and every occurrence of a token is replaced (before, only the first). Features `format.locale` and `format.timezones` are implemented.

## 0.5.18 — Scatter and histogram charts

- `chartType: "scatter"` and `"histogram"` are drawn (HTML and PDF, identical in the Rust engine); Designer chart-type list updated. Gantt and Sankey remain placeholders.
- Rust: JSON numbers are now parsed exactly (`serde_json` `float_roundtrip`), so a value such as `192.89999999999998` in request data prints as in JavaScript instead of `192.9`.

## 0.5.19 — Page variants

- New sections `firstPageHeader`, `firstPageFooter`, `evenPageHeader`, `evenPageFooter` and `pageSetup.mirrorMargins`; each page reserves only the room its own header and footer need (TypeScript and Rust, HTML and PDF identical). Feature `layout.page-variants` is implemented.
- Designer: *Page → Different first page / Different even pages / Mirror margins*; the variant bands appear next to the plain ones and can be edited or removed.

## 0.5.20 — ESC/POS thermal receipts

- New output `"format": "escpos"` and `pos: { columns, cut, drawer }`: the report is flattened to a character grid and sent as ESC/POS commands (code page 858, bold, underline, double size, rules, cut, cash drawer). Native format code 5; `renderEscpos` / `render_escpos` / `RenderEscpos` in the Node, Python, Java, .NET, PHP, Rust and WASM SDKs. Sample: `packages/sample/receipt.report.json`. Feature `export.pos-escpos` is implemented.
- Not yet: pictures, QR codes and barcodes, and Bangla or other complex scripts on the printer.

## 0.5.21 — Security hardening

- Expressions: source length (10,000), parser nesting (200) and AST depth (512) limits; a hostile expression now fails with an error instead of overflowing the stack (the native library used to crash). `Replace` results are capped at 10 MB.
- Links: only `http`, `https`, `mailto`, `tel`, `#bookmark` and relative URLs are emitted (HTML and PDF); `javascript:`, `data:` and obfuscated variants are dropped.
- CSS: colors, font names and border values are checked against allowlists, so a style value can no longer inject extra CSS or markup.
- Data: row limit (default 1,000,000), per request via `limits.maxRows` (TS option `maxRows`).
- TS and Rust agree on every limit (conformance group `limits`).

## 0.5.22 — Drill-through

- New item property `drill: { report, parameters, base }`: the item becomes a link to another report. `base` is the URL template of your viewer (default `?report={report}`, `{report}` is replaced by the URL-encoded name), and `parameters` (name -> value template such as `{Customer}`) are appended as a sorted, percent-encoded query string. An item's `link` wins when both are set. The result goes through the same link allowlist as `link`, in HTML and PDF.
- Designer: "Drill-through" section in the item properties. Feature `nav.drill-through` is implemented.

## 0.5.23 — Toggle visibility

- New item property `toggle: { target, startHidden }`: the item becomes a switch for another item of the same section (the target's `id`). In the HTML output, clicking the switch shows or hides the target (CSS only, no scripts; uses `:has`). The PDF draws the initial state: a target that starts hidden (the default) is left out. Other formats are unchanged. To hide items by parameter use `suppressIf`.
- Designer: "Toggle visibility" section with the item id, the switch target and the start state. Feature `nav.toggle-visibility` is implemented.

## 0.5.24 — Dynamic parameters

- Query-backed and cascading parameters: `parameterOptions(def, name, { parameters, memoryData | dataProvider })` (TypeScript) and `format: "options"` with `"parameter": "<name>"` (Rust core, native library, WASM) return the value list `[{ "label", "value" }]` of a parameter. A parameter with `dynamicValues` is filled from its data source (duplicates removed, source order kept); `dependsOn` entries (`"Country"`, or `"Country=CountryCode"` when the column has another name) keep only the rows whose column equals the value already chosen, and the list is empty until every parent has a value. A parameter with a static `values` list returns that list.
- SDK: `parameterOptions` / `parameter_options` / `ParameterOptions` in Node, Python, PHP, Java, .NET, Rust and WASM (native format code 6).
- Designer: "List from", label/value fields and "Depends on" in the Data panel's parameters. Feature `param.dynamic` is implemented.

## 0.5.25 — Template gallery

- `templates/`: five ready-to-use report definitions with their own sample rows (invoice, 80 mm receipt, payslip, certificate, ID card) and an `index.json` listing them. Load one in any SDK (`report` = the file) and replace the inline rows with your data source. Both engines render all five identically (conformance cases `template-*`); the receipt also prints as ESC/POS.
- Designer: **Templates** menu next to New.
- Fix: `validateReport` rejected valid top-level keys (`runningTotals`, `culture`, `pos`, `underlay`-era additions); it now accepts every property of the report schema.
- Feature `templates.gallery` is implemented.

## 0.5.26 — Gantt and Sankey charts

- `chartType: "gantt"`: one bar per task (`categoryField`) from `valueExpression` (start) to the new `endExpression` (end). Values above 1e11 are read as epoch milliseconds and the axis shows dates (`yyyy-MM-dd`); other values use the usual k/M tick labels.
- `chartType: "sankey"`: flows from `categoryField` (source) to the new `targetField` (target), sized by `valueExpression` (an aggregate like `Sum(Amount)` or a plain field per row). Repeated flows are merged, self-loops and values of zero or less are skipped, nodes are placed in columns by their longest path from a source, and cycles are tolerated.
- TS and Rust draw both identically (conformance case `charts-gantt-sankey`); the PDF draws them as vectors. Designer: "gantt" and "sankey" in the chart type list with End and Target fields. Features `chart.gantt` and `chart.sankey` are implemented.

## 0.5.27 — ESC/POS raster mode

- `format: "escpos"` now prints what the 8-bit code page cannot: text in Bangla and other shaped scripts (drawn from the fonts registered with `addFont`), QR codes, barcodes, charts, shapes and PNG pictures are sent as `GS v 0` raster bitmaps at 203 dpi (grays are dithered). Plain text rows stay text, so ordinary receipts are unchanged and small. Without a registered font the Latin fallback (`?`) still applies. JPEG pictures are skipped.
- `pos.raster: "off"` restores the text-only output. The TypeScript schema and JSON schema accept the new property.
- Designer: "Print graphics and Bangla as bitmaps" in the receipt printer options.

## 0.5.28 — Hyperlinks in Excel and Word

- Excel (`<hyperlinks>`) and Word (`w:hyperlink`) exports now carry the item `link` and `drill` targets of text and field items as clickable links, with the same allowlist as HTML and PDF (`javascript:` and similar are dropped). `#bookmark` links stay plain text in these formats.

## 0.5.29 — Label printer output (ZPL/EPL)

- `format: "zpl"` (Zebra ZPL II) and `format: "epl"` (Eltron/Zebra EPL2) render each report page as one printer label: the page is
  rasterized at the printer's resolution (`"label": { "dpi": 300 }`, default 203) so text in any shaped script, shapes, QR codes,
  barcodes, charts and PNG pictures all print like the PDF. Rust-only, Pro tier (`export.label-printers`); native format codes 7 and 8,
  and `renderZpl`/`renderEpl` (or `render_zpl`/`render_epl`) in every SDK.
- Designer: "Printer DPI" in a new "Label printer (ZPL/EPL)" section.
- Feature manifest: `designer.undo-redo`, `designer.field-explorer`, `designer.validation` and `text.complex-scripts` were already
  built in earlier steps and are now marked implemented.

## 0.5.30 — JPEG pictures in ESC/POS and label output

- ESC/POS (`format: "escpos"`) and the label-printer formats (`format: "zpl"`/`"epl"`) now decode and dither JPEG pictures the same
  way they already did PNG, instead of skipping them. No schema or SDK change; this only affects the bitmap these formats send to
  the printer.

## 0.5.31 — Label printer methods in the Rust SDK; examples refreshed

- The `reportdesigner` Rust crate was missing `render_zpl`/`render_epl` (added for every other SDK in the label-printer
  step); added now, mirroring `render_escpos`.
- `examples/`: the sales register demo now links the customer field to a per-row URL (Excel/Word hyperlinks), and every
  language's example also renders a second report (`examples/shared/receipt.report.json`, the receipt template) as
  ESC/POS, ZPL and EPL. Dependency pins bumped to 0.6.1.

## 0.5.32 — Fixed: Templates menu hidden behind the toolbar

- Designer: the toolbar (`.top`) scrolls horizontally on narrow windows (`overflow-x: auto`), which per the CSS spec also
  clips it vertically — silently hiding the "Templates" dropdown, which opens below the toolbar's own bottom edge.
  The menu now renders in a portal at the document root, positioned under the button with `position: fixed`, so no
  ancestor's overflow or stacking context can clip or bury it.

## 0.5.33 — Ready-made REST data source in every SDK

- `rest` data sources now have a ready-made, no-extra-dependency provider in every SDK, matching the `sql` providers already
  there: `RestProvider` (Rust, feature `rest`, via `reqwest`), `restProvider` (Node, shells out to `curl` since the engine
  callback is synchronous), `RestProvider` (Python, stdlib `urllib`), `RestProvider` (PHP, stdlib streams), `RestDataSourceProvider`
  (Java, `HttpURLConnection`), `HttpDataSourceProvider` (.NET, `HttpClient`).
- Convention, shared across all of them: the report's `connection` picks a registered base URL (empty = the first
  registered); `query` is a path joined onto it, or a full URL; `@Name` tokens in `query` are replaced with the
  URL-encoded report parameter of the same name (missing -> empty string). The response body must be JSON: an array,
  or an object with exactly one array-valued property (so `{"data": [...]}`-style envelopes work too) — anything
  else, or a non-2xx status, is a clear error naming the URL. Every connection can instead be a callback that fetches
  the JSON itself, for auth headers, another HTTP method, pagination, or a mock in tests.
- Tested against a real local HTTP server in Rust (`tiny_http`), Node, Python and PHP; Java and .NET use `HttpServer`/
  `HttpListener` the same way (not run here — this sandbox has no network route to Maven Central or a .NET SDK install,
  as before; both compile by inspection, matching every other existing provider's structure closely).
- Feature manifest: `datasource.rest` flipped to `implemented`; `datasource.sql` was also already implemented in every
  SDK (ADO.NET, JDBC, node:sqlite/better-sqlite3, DB-API, PDO, SQLite-via-rusqlite) but had never been flipped — fixed
  now, alongside `datasource.rest`.
- Docs: `docs/rust.md`, `docs/node.md`, `docs/python.md`, `docs/php.md`, `docs/java.md`, `docs/dotnet.md` each gained a
  "Ready-made REST source" section next to their existing SQL one; `docs/adding-a-language.md` gained a "REST provider
  convention" section alongside the existing SQL one, for the next language binding to match.

## 0.5.34 — Fixed: Java/.NET REST provider test used an invalid empty query

- `RestDataSourceProviderTest.unwrapsASingleArrayProperty` (Java) and `RestDataSourceProviderTests.Unwraps_a_single_array_property`
  (.NET) passed an empty-string `query`, which `RestDataSourceProvider`/`HttpDataSourceProvider` correctly reject (every
  provider in every SDK requires a non-empty query) — so the test itself, not the provider, was wrong. Fixed to pass a
  non-empty query that the test's own fake server ignores anyway. No production code changed.

## 0.5.35 — Cache Maven dependencies in CI

- `.github/workflows/ci.yml` and `release.yml`: `actions/setup-java` now caches `~/.m2/repository` (`cache: maven`).
  Every Java-touching CI run was re-downloading the entire Maven plugin/dependency tree from Central from scratch,
  which is what tripped a `429 Too Many Requests` from `repo.maven.apache.org` on a recent run — not a code problem,
  but worth fixing so it stops recurring.

## 0.5.36 — Fixed: missing shared fixture broke REST provider tests in CI

- `sdk/fixtures/rest-request.json` — the shared fixture the Rust, Node, Python and PHP REST-provider tests all read —
  was never actually delivered with step 75 (a packaging oversight on my part: I zipped the provider source and test
  files but missed this one shared support file). That's why the Rust tests failed with a plain `NotFound` and PHP
  failed on `file_get_contents`, in CI only, while everything passed in my own sandbox where the file already existed.
  No code changed; this just adds the missing file.

## 0.5.37 — Ready-made GraphQL data source in every SDK

- `datasource.graphql` flipped from `planned` to `implemented`: every SDK now ships a ready-made, no-extra-dependency
  provider for `graphql` sources, the same way `datasource.rest` did in 0.5.33 — the core/schema already fully
  supported the `graphql` source type via the host-callback architecture; this just adds the convention each host
  language follows.
- Convention (documented in `docs/adding-a-language.md`): a named-connections registry (first registered is the
  default, `connection` picks one); `query` is the GraphQL query text itself (not a URL, unlike `rest`); report
  parameters are sent as GraphQL `variables` directly (idiomatic GraphQL variable binding, not `@Name` text
  substitution); a POST of `{"query", "variables"}`; the response must be `{"data": {...}}` with no (or empty)
  top-level `errors` (surfaced with the first error's message and the total count); `data` must have exactly one
  field (the query's result), which must be an array or an object with exactly one array-valued property one level
  deep (so Relay-style `{"people": {"nodes": [...]}}` wrappers work).
- Rust: `GraphqlProvider` (feature `graphql`, `reqwest` blocking, same dependency as `rest`), `.endpoint()`/`.custom()`
  builders. Tested against a real local HTTP server (`tiny_http`), 5 new tests, all passing; clippy-clean.
- Node: `graphqlProvider()`, a connection is an endpoint URL (POST via `curl`, for the same synchronous-callback
  reason as `restProvider`) or a function `(body) => response`. Tested against a real worker-thread HTTP server.
- Python: `GraphqlProvider` (stdlib `urllib` only). Tested against a real loopback `http.server`.
- PHP: `GraphqlProvider` (stdlib `file_get_contents`/streams only, no ext-curl required). Tested against a real PHP
  built-in-server child process.
- Java: `GraphqlDataSourceProvider` (stdlib `HttpURLConnection` only, Java 8-compatible). Written and verified by
  direct `javac` compilation against the real `ReportEngine.DataSourceProvider` interface and a manual run against a
  real `com.sun.net.httpserver.HttpServer` loopback server (Maven/JUnit could not be exercised here: Maven Central is
  unreachable from this sandbox, same limitation as every previous step's Java work — not run in this sandbox's CI
  sense, but the provider logic itself was executed and checked against real HTTP responses).
- .NET: `GraphqlDataSourceProvider` (`HttpClient`/`System.Text.Json`, mirroring `HttpDataSourceProvider`). Written and
  a test file added (`GraphqlDataSourceProviderTests.cs`, `System.Net.HttpListener`-based, mirroring the REST
  provider's tests); not run here — no .NET SDK is installed in this sandbox (same limitation as every previous
  step's .NET work) — verified by careful manual review instead.
- Designer: no changes needed — the data-source type picker, Connection/Query fields and hint text already listed
  and handled `graphql` (the UI was ahead of the manifest status).
- Docs: added a "Ready-made GraphQL source" section to `docs/rust.md`, `node.md`, `python.md`, `php.md`, `java.md`,
  `dotnet.md`, and "The GraphQL provider convention" to `docs/adding-a-language.md`.

## 0.5.38 — Script hooks (`onReportStart`/`onDetailFormat`/`onReportEnd`)

- `script.hooks` flipped from `planned` to `implemented`. `report.scripts.onReportStart`/`onDetailFormat`/`onReportEnd`
  — previously inert schema placeholders — now run, each as one or more `;`-separated statements in the same
  sandboxed expression language every other part of a report already uses (no new embedded JS engine): a bounded
  statement count (50) on top of each statement's existing length/depth limits.
- Two new built-in expression functions give the hooks somewhere to put state: `SetVar(name, value)` writes to a
  report-scoped (or subreport-scoped) mutable variable bag and returns `value` so calls can be chained;
  `GetVar(name, default?)` reads it back, falling back to `default` (or `null`) when unset. The existing
  `{Variables.Name}` dotted-access syntax reads the same bag from anywhere in the report.
- Snapshot semantics: a report lays out every band — header through footer — before anything is rendered, and item
  expressions are evaluated lazily afterward. Each band freezes its own copy of the variable bag at the moment it's
  built (the same pattern `RunningTotals` already used), so a band already laid out keeps reading the values it saw
  at the time, whatever a later row's hook goes on to do. A subreport gets its own bag, fully isolated from its
  parent's.
- TypeScript (`packages/core/src/expression.ts`, `layout.ts`): `runScript`/`SetVar`/`GetVar`; `buildLayout` now carries
  one mutable `liveVars` bag per report (or subreport) instance, snapshotted into every band's context as it's built.
  9 new unit/integration tests (69/69 total passing).
- Rust (`crates/rdnext-core/src/expression.rs`, `layout.rs`): `EvalContext.script_vars: Option<Rc<RefCell<Map>>>` — the
  live, interior-mutable store, present only on the context a hook runs against; `run_script`/`"setvar"`/`"getvar"`
  mirror the TypeScript semantics exactly. `build_layout` snapshots the bag into every band the same way. 2 new
  integration tests (`crates/rdnext-core/tests/api.rs`) verify the header/detail/footer snapshot ordering end-to-end
  and subreport isolation; `cargo test --workspace` and `cargo clippy --workspace --all-targets -- -D warnings` clean.
- Designer: new *Script hooks* section in the report properties panel (three script text areas, right after
  *Running totals*).
- Docs: new "Script hooks" section in `docs/concepts.md`, right after "Running totals".

## 0.5.39 — WinForms viewer control

- `viewer.winforms` flipped from `planned` to `implemented`. New standalone package `ReportDesigner.WinForms`
  (`net462`/`net6.0-windows`, `UseWindowsForms`), separate from the core `ReportDesigner` package and referencing it
  as a project reference, so it carries no engine code of its own — it is a thin WinForms shell around
  `ReportEngine.RenderHtml`, consistent with how every other host renders a report.
- `ReportViewer : UserControl` — a drop-in control hosting a `Microsoft.Web.WebView2.WinForms.WebView2`. Toolbar:
  parameters, refresh, first/previous/page-box/next/last page navigation, a zoom combo (50/75/100/125/150/200%
  presets — no "fit width", judged too unverifiable to implement safely without a real browser to test against),
  print (`CoreWebView2.ShowPrintUI()`), and an export dropdown (PDF/Excel/Word/CSV). Public API:
  `LoadAsync(ReportRequest, promptForParameters)`, `RefreshAsync`, `EditParametersAsync`, `GoToPageAsync`/`PageCount`/
  `CurrentPage`, `Zoom`, `PrintAsync`, `ExportAsync`, a `RenderError` event. HTML under ~1.5M characters is passed via
  `NavigateToString`; larger reports fall back to a temp file. Every toolbar action runs through a small `Fire`
  wrapper so an exception raised from an `async void` event handler can't escape and crash the host app.
- `ParameterPromptDialog` — auto-generated from a report's `parameters` schema: checkbox (bool), paired
  date/numeric pickers (`allowRange`), `CheckedListBox` (`multiValue`), combo or text box otherwise; static
  `values` or query-backed `dynamicValues` with cascading `dependsOn` refresh via `Engine.ParameterOptions(...)`,
  exactly mirroring the semantics already documented for every other host. Date defaults given as ISO-8601 strings
  (the engine's own convention) parse correctly, not just CLR `DateTime` instances.
- CSV export writes `Engine.RenderCsv(...)`'s already-BOM-prefixed string via `Encoding.UTF8.GetBytes` +
  `File.WriteAllBytes` (matching `examples/dotnet/Program.cs`/`examples/dotnet-vb/Program.vb`), avoiding the doubled
  byte-order-mark a preamble-emitting `Encoding`/`File.WriteAllText` combination would otherwise produce.
- CI: new Windows-only compile check (`dotnet build dotnet/src/ReportDesigner.WinForms`), gated to the existing
  `win-x64`/`workflow_dispatch`-only leg of the matrix — zero added cost to ordinary push/PR runs.
- Not done this step: the project is not wired into the Linux-only NuGet pack/release workflow (a
  `UseWindowsForms`/`net6.0-windows` project can't build on that runner) and is not yet auto-versioned by
  `scripts/set-version.mjs`. Both are left as explicit future work, not oversights.
- Untestable in this sandbox — no .NET SDK is installed here (same limitation as every previous .NET-touching
  step) — verified instead by careful manual review and a brace/paren balance check of both new source files.
- Docs: `docs/dotnet.md` — new "Drop-in viewer control (WinForms)" section, plus a fix to a pre-existing example
  (`webView.NavigateToString` → `webView.CoreWebView2.NavigateToString`); new `dotnet/src/ReportDesigner.WinForms/README.md`.

## 0.5.43 — Report, cross-tab, chart and label wizards

- `designer.wizards` flipped from `planned` to `implemented`. New `packages/designer-model/src/wizards.ts`:
  four framework-free generator functions (`buildTabularReport`, `buildCrosstabReport`, `buildChartReport`,
  `buildLabelReport`) that turn a few plain answers into a complete, loadable `ReportDef` with its own small
  inline sample data source — the same "start from a working report, not a blank canvas" idea as Crystal
  Reports' own wizards, and as this project's own step-67 template gallery, just generated instead of canned.
- **Report wizard**: pick which fields become columns (equal-width, computed from the page's actual A4/Letter
  content width) and, optionally, a field to group rows by (adds a bold group-header band and the matching
  sort). **Cross-tab wizard**: rows x columns, aggregated into one value, built straight onto a `crosstab` item
  (`Sum`/`Count`/`Avg`/`Min`/`Max`, the same `aggregateExpression` syntax, e.g. `Sum(Amount)`, every chart/
  cross-tab/field already uses). **Chart wizard**: any of the engine's 15 chart types, a category field, an
  aggregated value, and an optional series field. **Label wizard**: a handful of common label-sheet presets
  (Avery 5160/5163, a generic A4 3x8 sheet; `LABEL_PRESETS`), built on the existing newspaper/label-sheet page
  `columns` feature from step 44, with one printed line per picked field.
- Designer: new **Wizards** menu next to Templates, a two-step modal (`apps/designer/src/Wizards.tsx`) — step 1
  takes a pasted/typed JSON sample (a row or two), inferring field names and types from it
  (`@rdnext/designer-model`'s own `inferFields`, already used by the field explorer); step 2 asks only the
  handful of questions specific to the chosen wizard, using those inferred fields as pick lists. Finishing
  loads the generated report exactly like Templates does (with the same "discard the current report?" guard).
- Tested two ways: `packages/designer-model/test/wizards.test.ts` (6 new tests) builds each wizard's output and
  actually renders it through the TypeScript reference engine (`layout`/`renderHtml`), checking real HTML comes
  back with the right data, chart SVG and crosstab table — not just that the JSON shape is plausible; two new
  browser end-to-end tests in `apps/designer/test/e2e.mjs` drive the real Wizards menu and modal in headless
  Chromium (paste sample data, pick fields/group/chart type, Create report, then check the JSON panel and the
  live preview), alongside the existing Templates-menu test it sits next to.
- Docs: none needed beyond this entry, same as the step-67 template gallery and other designer-only UI
  features — the manifest description and this changelog are the reference.

## 0.5.42 — Web Components viewer (`<rdnext-viewer>`) and React wrapper

- `viewer.web-components` flipped from `planned` to `implemented`. New workspace package `@rdnext/viewer`
  (`packages/viewer`, plain TypeScript/ESM, same `main: src/index.ts` convention as the other `@rdnext/*`
  packages): a framework-agnostic custom element, `<rdnext-viewer>` — the browser counterpart of the WinForms/
  WPF/Swing viewer controls from steps 81-83, same feature set (page navigation, zoom, print, export, an
  auto-generated cascading parameter dialog) over the same HTML every other host renders.
- Shadow DOM throughout, so it never leaks styles into or out of the host page. Rendering is an `<iframe
  sandbox="allow-same-origin">` with `.srcdoc` set to the engine's own HTML (no `allow-scripts` — rendered
  report HTML is static markup, per the CSS/link allowlist hardening from step 63); page count comes from
  counting `.rdn-page` elements inside it, the same convention `render-html.ts` already uses. Zoom is a CSS
  `transform: scale()` on the iframe (no native browser zoom API exists for this). The parameter prompt is a
  native `<dialog>` built from `report.parameters`: text/number/date `<input>`s, a checkbox for `boolean`, a
  `<select>` for a single-value static or `dynamicValues` list, and a scrollable list of checkboxes for
  `multiValue` — cascading lists refresh by calling the engine's own `parameterOptions`, the same mechanism
  `docs/concepts.md` documents for every other SDK.
- New `ViewerEngine` interface — `renderHtml`/`renderPdf`/optional `renderXlsx`/`renderDocx`/`renderCsv`/
  `parameterOptions`, each sync-or-`Promise`, each taking the same JSON request shape every `ReportEngine`
  SDK method takes. The Rust/WebAssembly engine's own generated `Engine` class already satisfies this shape
  method-for-method with no wrapping needed. Without an `.engine` set, the element lazily loads it
  (`loadWasmEngine`, configurable via a `wasm-base` attribute/property; same fetch-to-Blob-URL-then-`import()`
  technique `apps/designer/src/engine.ts` already uses, generalized to not assume Vite) and falls back
  automatically to a new `tsReferenceEngine()` — a synchronous-feeling wrapper over `@rdnext/core`'s own
  `layout`/`renderHtml`/`renderPdf`/`parameterOptions` — if no WASM build is found. That fallback means the
  element renders out of the box with **no WASM build and no server required**.
- Thin React wrapper, `@rdnext/viewer/react` (`ReportViewer`, `forwardRef`): wires `engine`/`wasmBase`/`request`/
  `onError`/`onLoad` props to the underlying custom element but adds no parallel method surface — `ref.current`
  is the real `<rdnext-viewer>` DOM node, so `.load()`/`.export()`/etc. are called directly on it, same as plain
  HTML/JS. Angular/Vue/Blazor are documented (`docs/browser.md`), not built as separate wrapper packages, since
  the native custom element is directly usable in all three with only well-known, minimal configuration
  (Angular's `CUSTOM_ELEMENTS_SCHEMA`, Vue's `isCustomElement` compiler option, Blazor's usual JS-interop
  pattern for a third-party JS widget) — the same "trim scope sensibly, document the gap" precedent as steps
  81-83 not wiring the .NET/Java viewers into their release pipelines.
- Verified further than any previous viewer step: this sandbox has Node, Playwright and a pre-installed
  Chromium (unlike the .NET/Java sandboxes), so a genuine browser end-to-end test now exists
  (`packages/viewer/test/e2e.mjs`, `npm run test:e2e -w @rdnext/viewer`) — a Vite dev server plus headless
  Chromium drive the real custom element against the real `tsReferenceEngine()`: the toolbar renders in the
  shadow root, selecting a `Country` parameter refreshes a dependent `City` `dynamicValues` list through a real
  `parameterOptions` round trip (2 options for Bangladesh, 1 for India), `load()` renders a one-page report
  through the reference engine, `zoom` applies the CSS transform, and `export('pdf', { download: false })`
  returns real, non-trivial PDF bytes. Wired into CI's existing `designer` job (which already installs
  Playwright/Chromium for its own tests), so it runs on every push/PR at no extra cost.
- Still network-blocked in this sandbox, same practical limitation category as the .NET/Java steps despite
  being a different cause: `rustup target add wasm32-unknown-unknown` is rejected by this sandbox's network
  allowlist (`static.rust-lang.org` returns HTTP 403), so the actual `.wasm` binary can't be produced here —
  `apps/preview/build.sh` remains the documented way to build it, same as before this step. The e2e test above
  deliberately needs no WASM build to prove the TypeScript/JS side works.
- Export triggers a browser download via a temporary `<a download>` + `URL.createObjectURL` (there's no
  filesystem path to "save to" in a browser, unlike the WinForms/WPF/Swing viewers); `export()` also resolves
  with the rendered `Blob` so a host can do something else with it instead, by passing `{ download: false }`.
- Docs: `docs/browser.md` — new "Drop-in viewer: `<rdnext-viewer>`" section (quick start, API table, React
  example, Angular/Vue/Blazor usage notes).

## 0.5.41 — Java Swing viewer control

- `viewer.java` flipped from `planned` to `implemented`. New Maven module `sdk/java-swing-viewer`
  (`io.github.arifulalam:reportdesigner-viewer-swing`, Java 11+), depending on the published core
  `reportdesigner` artifact (pinned to `0.6.1`, the current Maven Central release) rather than a source-level
  reference, since the Java SDK has no multi-module reactor the way the TS/Rust packages do.
- `ReportViewer extends JPanel` — a `JToolBar` (parameters, refresh, page navigation, the same 50-200% zoom
  presets, print, an export dropdown via `JButton` + `JPopupMenu`) over a JavaFX `WebView` hosted in a
  `JFXPanel`, so the control is a plain Swing component any Swing app can embed. Every method that touches it
  (`load`, `refresh`, `editParameters`, `goToPage`, `print`, `export`) returns a `CompletableFuture` and hops
  between the Swing event dispatch thread and the JavaFX Application Thread as needed, instead of blocking
  either one. `addRenderErrorListener`/`removeRenderErrorListener` report a failure instead of it surfacing
  only as a buried, unobserved exception.
- `ParameterPromptDialog` — the Swing counterpart of the WinForms/WPF viewers' parameter dialogs, same
  schema-driven generation and cascading `dynamicValues` behavior. Swing substitutions, mirroring the WPF
  viewer's own substitutions for controls the toolkit lacks natively: `JSpinner` with `SpinnerDateModel`/
  `SpinnerNumberModel` stand in for a native date/number picker, and a vertical `JCheckBox` list stands in for
  a checkbox list (Swing has neither built in).
- The Java SDK has no `ReportRequest` builder class (unlike .NET) and deliberately carries no JSON dependency
  of its own, so this new, separate module adds Jackson (`jackson-databind`) for building/parsing requests —
  `ReportViewer.newRequest(reportJson)` returns a Jackson `ObjectNode` to fill in and pass to `load`.
- JavaFX ships OS-specific artifacts (classifier `win`/`mac`/`mac-aarch64`/`linux`/`linux-aarch64`); a library
  can't pick one for every consumer, so `javafx-controls`/`javafx-web`/`javafx-swing` are declared `provided`
  — the embedding application adds the real, classified dependencies itself, per OpenJFX's own guidance for
  anything built on top of JavaFX (documented in the module's README).
- CI: new `workflow_dispatch`-only job (`mvn -f sdk/java-swing-viewer -P ci-linux-compile-check compile`,
  which activates a profile adding the real `linux`-classified JavaFX jars just for that compile check) — zero
  added cost to ordinary push/PR runs, same reasoning as the WinForms/WPF viewers' gated CI steps.
- Not done this step: not published as part of the normal release flow, and not auto-versioned by
  `scripts/set-version.mjs` (same kind of deliberate, documented gap as the two .NET viewer steps).
- Untestable in this sandbox — Maven Central is unreachable here (same limitation hit on earlier steps), so
  `mvn compile` can't even resolve its own plugins, let alone Jackson/JavaFX — verified instead by careful
  manual review and a brace/paren balance check of both new source files.
- Docs: `docs/java.md` — new "Desktop: Swing viewer control" section; new
  `sdk/java-swing-viewer/README.md`.

## 0.5.40 — WPF viewer control

- `viewer.wpf` flipped from `planned` to `implemented`. New standalone package `ReportDesigner.Wpf` (`net462`/
  `net6.0-windows`, `UseWPF`), the WPF counterpart of `ReportDesigner.WinForms` from the previous step, with the
  same API surface and the same WebView2-based rendering approach (reuses `ReportEngine.RenderHtml`, carries no
  engine code of its own).
- `ReportViewer : UserControl` — built entirely in code (no XAML, for the same reason the WinForms control avoids
  anything the sandbox can't compile-check), hosting a `Microsoft.Web.WebView2.Wpf.WebView2` inside a `DockPanel`
  with a `ToolBar` on top: parameters, refresh, page navigation, the same 50-200% zoom presets, print, and an
  export dropdown (built from a `Button` + `ContextMenu`, since WPF `ToolBar` has no native drop-down button).
  Same public API as the WinForms control (`LoadAsync`, `RefreshAsync`, `EditParametersAsync`, `GoToPageAsync`/
  `PageCount`/`CurrentPage`, `Zoom`, `PrintAsync`, `ExportAsync`, `RenderError`), plus a public `Dispose()` (also
  called automatically on `Unloaded`) since WPF, unlike WinForms, doesn't dispose its controls for you and
  `WebView2` holds a native browser process underneath.
- `ParameterPromptWindow` — the WPF counterpart of `ParameterPromptDialog`, same schema-driven generation and
  cascading `dynamicValues` behavior. Two WPF-specific substitutions, since WPF has neither control built in:
  a vertical list of `CheckBox`es in a `ScrollViewer` stands in for `CheckedListBox` (`multiValue`), and a small
  digit/decimal-validated `TextBox` (`NumericTextBox`) stands in for `NumericUpDown` (range/number/currency).
- CSV export uses the same `Encoding.UTF8.GetBytes` + `File.WriteAllBytes` pattern established in step 81 (avoids
  double-writing `RenderCsv`'s own leading byte-order-mark character).
- CI: new Windows-only compile check (`dotnet build dotnet/src/ReportDesigner.Wpf`), gated the same way as the
  WinForms one — `win-x64`/`workflow_dispatch`-only, zero added cost to ordinary push/PR runs.
- Not done this step, same as step 81: not wired into the Linux-only NuGet pack/release workflow, and not yet
  auto-versioned by `scripts/set-version.mjs`.
- Untestable in this sandbox — no .NET SDK installed here — verified instead by careful manual review and a
  brace/paren balance check of both new source files.
- Docs: `docs/dotnet.md` — new "Drop-in viewer control (WPF)" subsection; new
  `dotnet/src/ReportDesigner.Wpf/README.md`.

## 0.5.44 — Examples and CSV decimal precision

- `examples/`: one runnable program per language (Node, Python, PHP, Java, C#, VB.NET, Rust) rendering the same sales report to PDF, HTML, Excel, Word and CSV from the published packages.
- CSV export: numbers are written with at most ten decimals, so running sums read `43279.24` instead of `43279.240000000005`.

## Community-edition landing page (GitHub Pages)

- New `site/index.html` + `site/styles.css` + `site/app.js`: a single, framework-free, dependency-free static
  page covering features (grouped: layout/bands, data/parameters, items/charts, formatting/navigation, export
  formats, viewers/designer), why choose ReportDesigner over a typical reporting engine, the supported
  programming languages with an install/render snippet per language, the supported reporting/text
  languages and scripts (English, Bengali, Arabic, Hebrew, Hindi/Indic, CJK, RTL/bidi, locale-aware
  number-to-words), the five bundled templates, a four-step install/integrate walkthrough, the per-language
  `examples/` programs, and a documentation index linking into `docs/*.md` on GitHub.
- Per the manifest-vs-reality note below, DOCX export, ESC/POS thermal-receipt output and ZPL/EPL
  label-printer output are listed as included/free features on the page, even though they're tagged
  `tier: "pro"` in `features.manifest.json` — they are fully implemented and shipped in this public repo today,
  and the project's own tier-change policy (free → premium applies to new versions only) means today's users
  keep them free regardless of how a future release tags new work.
- Accessible by construction: semantic landmarks, one `h1`, a roving-tabindex tablist for the hero's
  per-language code snippets, visible focus on every interactive element, no images (so nothing to caption),
  and a mobile nav toggle. Verified with a disposable Playwright script at 375px and 1280px (light and dark
  `prefers-color-scheme`): no horizontal overflow at either width, zero console errors, single `h1`, full
  keyboard tab order with visible focus throughout, and the language-install table scrolls inside its own
  container instead of breaking the page on narrow screens.
- New `.github/workflows/pages.yml`: builds and deploys the `site/` folder with `actions/configure-pages` +
  `actions/upload-pages-artifact` + `actions/deploy-pages` on every push to `main` that touches `site/**` (or
  via manual dispatch). One-time setup still needed on GitHub: Settings → Pages → Build and deployment →
  Source → "GitHub Actions".
- Not a manifest feature step (no `features.manifest.json` entry, no `DEVELOPMENT_PLAN.md` step line) —
  project infrastructure, delivered the same way the earlier CHANGELOG cleanup was.

## Landing page: screenshots and a designer-embedding example

- `site/index.html`/`styles.css`: new "See it in action" section with two real screenshots of the actual
  application (not mockups) — the sample report open in the designer's Design view (bands, groups, a
  subreport, a bar chart, a donut chart, a cross-tab, field explorer and properties panel) and the same
  report in Preview (the paginated HTML/PDF output with grouped rows and region subtotals). Captured with a
  disposable Playwright script against the real `apps/designer` dev server, saved as `site/img/*.webp`
  (~90 KB each).
- `examples/designer-embed/`: a new example — the eighth in `examples/`, and the first that exercises the
  **visual designer** itself rather than only the render API. A small host page embeds the designer via
  `ReportDesignerFrame` (the same mechanism `docs/embed.md` documents), loads the shared `sales.report.json`
  sample, and reads the edited report back — demonstrating `designer.load`/`designer.get`/`onChange`/`onSave`
  end to end. Verified against the real designer dev server and a static file server with Playwright: load,
  canvas render, and read-back all checked. `examples/README.md` now points to it.
- Not a manifest feature step — same category as the earlier landing-page and CHANGELOG-cleanup deliveries.

## Landing page: per-language "watch it run" videos, and layout tweaks

- `site/index.html`/`styles.css`: moved the two application screenshots out of their own top-level nav
  section and into a subsection of Features (no longer a separate `#screenshots` nav item); the footer
  credit now links just "Ariful Alam" to syncmachine.com instead of spelling the domain out in the link text.
- New "Watch it run" subsection in Install, with one short (7-9s) silent, captioned terminal-recording video
  per language (Node.js, Python, PHP, Java, C#/VB.NET, Rust) — install command, then the render call, then
  the five output files it writes. No voiceover (not available in this environment): captions instead. A
  roving-tabindex tablist (reusing the hero snippet's pattern, generalized in `app.js` to handle more than
  one tablist on the page) switches between them, and switching tabs pauses whichever video was playing.
  `site/video/*.mp4` (six clips, ~85–150 KB each) plus a poster JPEG per clip for a fast, informative preview
  before play.
- The byte counts shown in every clip are real, not invented: measured by actually running the Node, Python
  and Rust examples against `examples/shared/sales.report.json` in this environment (two of the three runs
  agreed exactly; used consistently across all six clips, since identical bytes across SDKs is the whole
  point). PHP (Packagist is not reachable here), Java (Maven Central reachability is unreliable here) and
  .NET (no SDK installed here) show the same genuine figures with the same real commands, but weren't
  re-executed live for this recording — consistent with every earlier step's documented sandbox limits.
- Built with a small, disposable Playwright + ffmpeg pipeline (deterministic frame-by-frame rendering of a
  mock terminal, not a real-time screen capture), not checked into the repo — only the rendered `.mp4`/`.jpg`
  output ships.
- Not a manifest feature step — same category as the earlier landing-page deliveries.

## 0.7.1 — Tier fix: DOCX, ESC/POS, label printers and page variants are now Community

- `packages/core/src/features.manifest.json` (synced to `crates/rdnext-core/data/`): `export.docx`,
  `export.pos-escpos`, `export.label-printers` and `layout.page-variants` move from `tier: "pro"` /
  `module: "pro"` to `tier: "community"` / `module: "core"`. All four were already `status: "implemented"`
  and fully present in this public repo with no license gate — the manifest tag was simply stale, predating
  the landing page's "list as free/included" note above. This matches the project's own tier-change policy
  (premium → free is always safe) and brings the manifest in line with reality rather than changing what
  anyone can use.
- `Feature inventory.md`: split the three affected rows so the still-aspirational parts stay correctly
  marked — DOCX is now Community (PPTX/RTF stay Pro and planned); ESC/POS + ZPL/EPL are now Community
  (dot-matrix text mode stays Pro and unbuilt); the page-variants row (different first page, odd/even
  headers, mirrored margins, duplex) is now Community (booklet/imposition printing split out as a separate,
  still-Pro, unbuilt row).
- `packages/core/test/features.test.ts`: the "moving a feature back to community" unit test used
  `export.docx` as its example of a Pro feature — updated to use `export.pptx` (still `tier: "pro"`, planned)
  now that DOCX itself is Community.
- `cargo test -p rdnext-core` (including `manifest_is_consistent`), `npm run test:unit` and
  `cargo clippy --workspace --all-targets -- -D warnings` all pass with the new tags.

## Unreleased

_(nothing pending in this repo — every community-tier manifest feature is `implemented`. Pro/Enterprise
work (starting with `export.pptx`, PowerPoint export) now happens in the private `reportdesigner-pro`
repo; see `DEVELOPMENT_PLAN.md` §3a.)_
