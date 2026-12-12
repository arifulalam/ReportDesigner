# Concepts

## The pieces

1. **Report definition**: a JSON file saved by the designer (`*.report.json`). It holds the layout, expressions, groups,
   parameters and data-source declarations. Version it with your code. A JSON Schema is in
   `packages/sample/report-schema-1.0.json`; a sample is `packages/sample/invoice.report.json`.
2. **Request**: what you send for one render.

   ```json
   {
     "report":     { "...": "the report definition" },
     "parameters": { "Region": "EU", "MinAmount": 500 },
     "data":       { "invoices": [ { "InvoiceNo": "A-1", "Amount": 120.5 } ] },
     "subreports": { "region-customers.subreport.json": { "...": "..." } },
     "now":        "2026-11-26T09:00:00Z",
     "tier":       "community",
     "grants":     []
   }
   ```
3. **Engine**: create one per process, optionally add fonts and a data-source callback, then call `renderHtml`,
   `renderPdf`, `renderXlsx` or `renderDocx`.

Every SDK exposes the same shape; only the spelling differs (`RenderPdf`, `renderPdf`, `render_pdf`).

## Where the data comes from

| Source type in the report | Who supplies the rows |
|---|---|
| `inline` | the report file itself (`rows`) |
| `memory` | **you**, in the request's `data` under the source's name (any rows you already have: ORM results, API responses) |
| `sql`, `rest`, ... | **your callback** (the engine calls it with the source definition and the report parameters in effect, you return rows) |

The engine never opens a database connection itself. That keeps it identical on every platform and means any database works:
SQL Server, SQLite, PostgreSQL, MySQL, Oracle, MongoDB, a REST API, anything you can turn into rows.

Ready-made providers handle the common case. For `sql` sources they all follow the same convention:

- The report source has `connection` (a name **you** register, empty = the first registered) and `query`.
- `@Name` in the query is bound from the report parameter `Name` (missing = `NULL`). Quoted strings, `[identifiers]`,
  comments and `@@globals` are left alone.
- The providers sit on each platform's standard database layer (ADO.NET, DB-API, PDO, JDBC), so SQL Server, SQLite,
  PostgreSQL, MySQL and others work with their usual drivers. SQLite is what the automated tests run against; SQL Server
  works through the same layer (Microsoft.Data.SqlClient, pyodbc/pymssql, pdo_sqlsrv, the Microsoft JDBC driver). For a
  database without a standard driver, write the callback yourself (it is a few lines in any language).

Prefer `memory` sources when your application already loaded the data (ORM, API): you control paging, security and caching,
and the request is self-contained and reproducible.

## Hiding repeated values

A field item can have `"suppressIfDuplicated": true` (designer: *Conditions > Hide if same as previous row*). The value is hidden when it
equals the same item's value in the previous row of the same section, which gives the familiar "customer name only on the first line"
layout. It starts afresh at every group header, and an empty value equals another empty value. Empty space is left where the value was.

## Repeating group headers

Set `"repeatHeader": true` on a group (designer: the ↻ box next to the group) and its header band is printed again at the top of every
page the group continues onto, so long groups never lose their heading. With nested groups the outer headers come first. A group
whose own header starts the page is not doubled.

## Printing a section at the bottom of the page

`"printAtBottom": true` on a section (designer: *Print at bottom*) places it at the bottom of the page it falls on, just above the page
footer, and the page ends after it; the next section starts a new page. Use it for totals on an invoice or a group footer that
should sit at the foot of its page. Leave the section's `newPageBefore` off, since the page already ends after it.

## Radar, funnel, gauge, waterfall, heat map and treemap charts

Chart `chartType` also accepts `radar`, `funnel` and `gauge`, on top of bar, line, area, pie and donut.
- **radar** draws one axis per category (at least three read well) and one polygon per series, on a scale from 0 to the largest value.
- **funnel** draws the first series as stacked stages, widest value at full width, each stage tapering to the next.
- **gauge** shows one number: the first value of the first series, on a half-circle scale from `min` to `max` (default 0 to 100), with
  the value printed in the middle. Use an aggregate such as `Sum(Amount)` or `Avg(Score)` as `valueExpression`.

Three more chart types:
- **waterfall** reads the first series as changes: each category floats from the running total before it to the running total after it
  (green up, red down) and a final "Total" bar closes the chart.
- **heatmap** is a grid of categories (across) by series (down), each cell shaded from light to dark blue by its value and labelled when it is big enough.
  Set `seriesField` to get rows; without it the heat map is a single strip.
- **treemap** fills the chart with one rectangle per category, its area proportional to the value of the first series (zero and negative
  values are left out; negatives count by their absolute value), largest first.

Two more:
- **scatter** plots one dot per category: x is the category read as a number (its position when it is not a number), y is the value. Each series gets its own colour and the axes are scaled to the data.
- **histogram** shows how the values are distributed: the first series' values (one per category, e.g. the total per customer) fall into equal-width bins,
  with the number of bins from Sturges' rule (1 + log2 of the count, rounded up), and each bar counts the values in its bin.

All of them are drawn as vector graphics in HTML and PDF. Gantt and Sankey still show a placeholder.

## Thermal receipt printers (ESC/POS)

`"format": "escpos"` (Node `renderEscpos`, Python `render_escpos`, Java `renderEscpos`, .NET `RenderEscpos`, PHP `renderEscpos`, Rust `render_escpos`,
WASM `renderEscpos`) returns the bytes to send to a receipt printer unchanged (a raw print queue, a TCP socket to port 9100, a serial or USB
device, or WebUSB / Web Serial in a browser). It works with Epson TM and the many compatible printers (Star in ESC/POS mode, Xprinter, …).
`packages/sample/receipt.report.json` is a ready-made 80 mm receipt.

- **Paper width**: one column is one printer dot-pitch of 12 dots (4.256 pt), so a page whose usable width is 204 pt prints 48 columns (80 mm paper)
  and 136 pt prints 32 columns (58 mm paper). Set the page width and zero margins to match your paper, or force the count with
  `"pos": { "columns": 42 }` (16–96).
- **Layout**: texts that share a vertical position form a line and start at the column under their left edge; right and centre alignment work
  inside the item's box; text wraps inside its box (numbers and dates are cut to it). A horizontal line at least 40 % of the width prints as a row of
  `-` (`=` when it is 2 pt or thicker). Bold and underline are kept, and a line whose text is 18 pt or larger prints in double width and height
  (so keep a line's items within half the columns). The page header prints once, the page footer once at the end, and pages run together as one receipt.
- **Options** (`pos`): `cut` (default true) feeds and cuts after the last line; `drawer` (default false) opens the cash drawer first; `raster` (`"auto"` default, or `"off"`) controls bitmap printing.
- **Characters**: code page 858 (Western European and the euro sign). `৳` prints as `Tk`, `₹` as `Rs`, and anything else the printer lacks as `?`.
  Everything else is printed as a bitmap (`GS v 0`, 203 dpi, dithered grays): text with characters the code page lacks (Bangla, Arabic, Hindi and
  other shaped scripts, using the fonts registered with `addFont`), QR codes, barcodes, charts, shapes and PNG/JPEG pictures. Lines the code page can print
  stay plain text; neighbouring graphics are grouped into one bitmap per band of rows. Set `"pos": { "raster": "off" }`
  for text-only output (unprintable characters become `?`, graphics are left out), which is also the safest choice for very old printers.

## Label printers (`format: "zpl"` / `"epl"`)

`format: "zpl"` renders Zebra ZPL II for label printers; `format: "epl"` renders the older Eltron/Zebra EPL2 dialect. Each report page becomes
one label: the whole page is rasterized at the printer's resolution (so every item — text in any script the registered fonts can shape, shapes,
QR codes, barcodes, charts and PNG/JPEG pictures — prints pixel for pixel like the PDF), wrapped in `^XA`...`^XZ` (ZPL) or `N`...`P1` (EPL). The
page's size in points becomes the label size in dots. `"label": { "dpi": 300 }` matches a printer set to 300 dpi; the default is 203, the
resolution of most desktop label printers. ZPL sends the raster as a `^GFA` ASCII-hex graphic field; EPL sends it as a binary `GW` graphic.


## CSV export

`"format": "csv"` (Node `renderCsv`, Python `render_csv`, Java `renderCsv`, .NET `RenderCsv`, PHP `renderCsv`, Rust `render_csv`, WASM `renderCsv`)
returns the report as a table in text. Rows and columns are rebuilt from the layout like the Excel export: texts that share a vertical position
form a row, texts that share a left edge form a column, the page header appears once and page footers are left out. Numbers are written raw
(`1234.5`, no thousands separator or currency symbol), dates as ISO-8601 (`2026-03-05`, or with the time when there is one), other text as
displayed. The file is UTF-8 with a byte-order mark so Excel reads Bangla and other scripts, lines end in CRLF, and text that would run as a
spreadsheet formula (starting with `=`, `+`, `@`, tab or CR) gets a leading apostrophe. Pictures, shapes and charts are not exported.

## Amounts in words

`NumberToWords(n, language, major, minor)` spells a number out, for cheques and invoices: `{NumberToWords(Total, "en-in", "Taka", "Paisa")}`
gives "one thousand two hundred thirty-four Taka and fifty Paisa". Languages: `"en"` (thousand, million, billion; the default),
`"en-in"` (thousand, lakh, crore) and `"bn"` (Bangla: হাজার, লাখ, কোটি, with the irregular numbers below 100). Without `major` the fraction is
read digit by digit (up to six places: "three point one four"); with it the amount is money, rounded to two places, and the `minor` unit is
named only when it is not zero. Negative numbers start with "minus" (Bangla ঋণাত্মক). Values of a quadrillion or more, and values that
are not numbers, give an empty string.

## Underlay: watermarks and backgrounds

`"underlayFollowing": true` on a section (designer: *Underlay following*) makes it take no room: it is printed behind the section that
follows it, from the same top edge, so that section's text lies on top of it. On the **page header** it underlays the whole page body
(a "DRAFT" or "CONFIDENTIAL" watermark or a background that appears on every page); on the **page footer** it rises from the
bottom edge of the body. On any other section it underlays just the next band and always stays on the same page as it.
Position the underlay's items relative to the section's top edge. A band's own `backgroundColor` is drawn too, so a tinted underlay
band works as a highlight. Underlay is not combined with columns (an underlay details band is drawn full width).

## Bookmarks and the document map

`"bookmark"` on a section (designer: *Bookmark*) names the place where that band is printed, with a template filled from the row:
`"bookmark": "{Customer}"` on a group header. It does three things:

- it is a **link target**: an item with `"link": "#Acme"` jumps to the bookmark named `Acme` (HTML and PDF), so a first page can list the
  groups as a table of contents;
- in HTML the band gets `id="rdn-bm-<name>"` (the name percent-encoded where needed);
- in the PDF it adds an entry to the **document map** (the outline or bookmarks panel of a viewer). Group header and footer bookmarks nest
  by group level; the bookmarks of other sections (details, report header) are children of the latest group entry.

Names are matched exactly; if several bands share a name the first one is the link target (all of them appear in the outline). A bookmark that is
empty after filling in is skipped. Excel and Word output ignore bookmarks.

## Hyperlinks

Any item can carry `"link"`, a URL template filled from the row like text is: `"https://example.com/orders/{OrderId}"`, `"mailto:{Email}"`,
`"tel:{Phone}"` (designer: *Hyperlink*). HTML wraps the item in an `<a href>`; PDF adds a clickable link rectangle over the item's box
(`width` x `height`, default 100 wide and one text line high). A link that is empty after filling in (a missing field) is dropped. In the PDF the
target is written as an ASCII URI, with spaces and non-ASCII characters as `%XX` (UTF-8). In Excel and Word, text items with an external link
(and drill-through links) become clickable hyperlinks; `#bookmark` links stay plain text there because those formats have no matching target.

## Running totals

`RunningSum(Amount)`, `RunningCount()` and `RunningAvg(Amount)` are cumulative: in a detail row they cover the scope's rows up to and including
that row (the group's rows, or the whole report when there are no groups); in a footer they cover the whole scope.

For more control, declare named **running totals** in the report (designer: *Running totals*) and read them with `{RunningTotal("name")}`:

```json
"runningTotals": [
  { "name": "ytd", "value": "Amount" },
  { "name": "bigOnes", "value": "Amount", "op": "count", "when": "Amount >= 1000", "resetGroup": "Region" }
]
```

`value` is a field or expression, `op` is `sum` (default), `count`, `avg`, `min`, `max` or `distinctcount`. A total accumulates, in print order,
over the rows for which `when` is true (default: all rows). It restarts at the start of every instance of the group named in `resetGroup`, and/or
before any row for which `resetWhen` is true; otherwise it runs through the whole report. A group header shows the value after its reset, a
detail row the value including itself, and a group footer the value after the group's last row.

## Script hooks

`report.scripts` runs small pieces of logic at three points in a report's own life (designer: *Script hooks*):

```json
"scripts": {
  "onReportStart": "SetVar(\"Total\", 0)",
  "onDetailFormat": "SetVar(\"Total\", GetVar(\"Total\") + {Amount})",
  "onReportEnd": "SetVar(\"Summary\", \"Grand total: \" + FormatNumber(GetVar(\"Total\"), 2))"
}
```

- **`onReportStart`** runs once, before the report header is built.
- **`onDetailFormat`** runs once per detail row, just before that row is built, in print order.
- **`onReportEnd`** runs once, before the report footer is built, after every detail row.

Each hook is one or more statements in the same expression language used everywhere else in a report, separated by `;` (up to 50 per hook); a
hook's own return value is never shown anywhere — only its side effects matter. Those side effects go through two built-in functions that read
and write a report-scoped variable bag:

- **`SetVar(name, value)`** stores `value` under `name` in the bag and also returns `value`, so calls can be chained or embedded: `SetVar("n",
  GetVar("n") + 1)`.
- **`GetVar(name, default?)`** reads it back, falling back to `default` (or `null`) when `name` hasn't been set yet.

The ordinary `{Variables.Name}` dotted-access syntax reads the same bag from anywhere else in the report — a text item, a field's `value`, a
`suppressIf`, another hook — but only `SetVar` (and so, in practice, only a hook) can change it.

**Each band sees the bag as it stood when that band was built, not as it ends up after later rows run.** A report, laid out once, builds every
band — report header through report footer — before anything is rendered; only afterward does rendering walk those bands and read their items.
So the variable bag is *snapshotted* into each band at the moment it's built: the report header, built before any row, always sees the bag as
`onReportStart` left it; each detail row sees it as of its own position, after that row's own `onDetailFormat` has run but before any later
row's; the report footer sees it after `onReportEnd`, with the benefit of every row that came before. A hook with no effect on earlier bands —
however much later the report is actually rendered — is the whole point of this: it reads like a running commentary that unfolds down the page,
not a value that could retroactively change what was already printed above it.

A **subreport** gets its own, independent variable bag — `SetVar` inside a subreport's hooks never affects the parent report's variables of the
same name, and vice versa — the same isolation a subreport already has for running totals and group state.

## Selecting, ordering and cutting groups

Three group properties work on an aggregate of each group's rows (any aggregate expression: `Sum(Amount)`, `Count()`, `Avg(Price)` …):

- `"having": "Sum(Amount) >= 1000"`: *group selection*. Only groups for which the condition is true are printed.
- `"sortBy": { "aggregate": "Sum(Amount)", "direction": "desc" }`: order the groups by the aggregate instead of by key (`sort` is ignored).
- `"topN": { "n": 5, "aggregate": "Sum(Amount)", "otherLabel": "Others" }`: keep the five groups with the largest aggregate. With `otherLabel`
  the remaining groups are merged into one last group with that label as its value; without it they are dropped. Combine with `sortBy` to
  re-order the kept groups.

They apply in that order (selection, top-N, sort), and at every nesting level, so inner groups can be cut per outer group. **Report
totals, the report footer and `row_count` cover only the printed groups**; an outer group's own totals also shrink when its inner groups are cut.

## Grouping on ranges

`"interval"` on a group buckets its key instead of grouping on every distinct value (designer: the interval picker in *Grouping*):

| `interval` | Group value | Example |
|---|---|---|
| `{ "unit": "hour" \| "day" \| "week" \| "month" \| "quarter" \| "year" }` | start of the period, as a date (weeks start on Monday) | `2026-03-01` for any day in March 2026 |
| `{ "size": 100 }` | lower bound of the numeric range | `250` for 250 to 349.99 |
| `{ "chars": 1 }` | first N characters, upper-cased | `A` for "apple" and "Avocado" |

Show a date group with `{FormatDate(Groups.M, "MMM yyyy")}`. Dates are read as UTC (no machine timezone); values that are not a date or number
(empty, unparseable) form their own group. Groups appear in first-seen order unless `sort` is set, so set `"sort": "asc"` for a calendar order.

## Page numbers that restart per group

`"resetPageNumber": true` on a group (designer: the **#1** checkbox) starts every instance of that group on a new page and restarts
`PageNum()` and `TotalPages()` there: a report of 3 customers shows "Page 1 of 4", "Page 2 of 4" … for the first customer, then
"Page 1 of 2" for the next. Pages before the first such group keep their own count, and the physical page count of the whole document is
unchanged (HTML `data-page` and the PDF page order stay continuous). Only page headers and footers are renumbered.

## Different first page, odd/even pages, mirrored margins

Besides `pageHeader` and `pageFooter`, `sections` can hold `firstPageHeader`, `firstPageFooter`, `evenPageHeader` and `evenPageFooter`
(designer: *Page → Different first page / Different even pages*, then edit the new bands like any other):

- **first** is used on physical page 1, **even** on pages 2, 4, 6 …; all other pages use the plain `pageHeader` / `pageFooter`.
  First wins over even, and a variant you did not define falls back to the plain section.
- A variant may have a different height; each page reserves exactly the room its own header and footer need, so a tall letterhead on page 1
  does not waste space on the following pages. An empty section (`{ "height": 0, "items": [] }`) prints nothing, e.g. no footer on page 1.
- Variants follow the physical page, not the displayed number: `PageNum()` after a page-number reset still prints the displayed number.
- `"pageSetup": { "mirrorMargins": true }` swaps the left and right margin on even pages, for double-sided printing with a binding margin (HTML and PDF).
  XLSX and DOCX exports keep their own page setup.

## Columns and label sheets

`"pageSetup": { "columns": { "count": 3, "gap": 10 } }` (designer: *Page → Columns*) packs consecutive **details** bands side by side,
left to right, then down: three labels per row, then the next row. Column width is `(content width − gap × (count − 1)) / count`; each
details band is laid out in a box that wide, and a row is as tall as its tallest band. Page headers and footers, report sections and
group headers/footers stay full width, and a group header ends the current row. A last row with fewer bands leaves the remaining
slots empty. By default the fill order is *across*.

`"direction": "down"` (designer: *Fill order*) switches to newspaper order: the first column is filled to the page's remaining height, then
the second, and so on; when all columns are full a new page starts. With few rows everything stays in the first column. In this mode
`newPageAfter` and `printAtBottom` on the details section are ignored, and band heights should be fixed so the columns fill predictably.

For mailing labels or label sheets, set the page size and margins to the sheet, the column count and gap to the label grid, and the
details section to the label height with `"canGrow": false`. Heights are estimated at full width, so details in columns should have a
fixed height, or text that wraps in the narrower column may overflow it.

## Parameters

Report parameters (`?Region` in expressions, `@Region` in SQL) have declared types and defaults in the report.
Pass values in `parameters`; anything you omit takes the report's default. Dates may be ISO-8601 strings.

## Time

`Today()` and `Now()` use the request's `now`; if you leave it out the SDK fills in the current UTC time. Pass a fixed
`now` in tests and for reproducible archives: the same report, data and `now` give byte-identical HTML and PDF.

## Locale, currency and time zone

A report can carry a `culture`; without one every format function keeps its plain output (`1,234.50`, `yyyy-MM-dd`, UTC).

```json
"culture": { "locale": "bn", "currency": "BDT", "timeZone": "Asia/Dhaka" }
```

- **locale**: `en` (default), `en-IN`, `bn`, `hi`, `de`, `fr` (`bn-BD`, `de_DE` fall back to their language). Sets the group and decimal separators,
  lakh/crore grouping (`12,34,567.89`) for the Indian locales, native digits (`১২,৩৪,৫৬৭`), and month and day names. An unknown locale is English.
- **currency**: the code `FormatCurrency` uses when you pass no symbol (`BDT` prints `৳`; unknown codes print as given). A symbol or code in the call wins.
- **timeZone**: an IANA name from the built-in table (for example `Asia/Dhaka`, `Asia/Kolkata`, `America/New_York`, `Europe/London`, `Australia/Sydney`; the US, EU,
  Australian and New Zealand daylight-saving rules are built in) or a fixed offset (`+06:00`, `UTC+5:30`, `-0230`). `Now()` and `Today()` are shifted into this zone.
  Date-only values and values with no time are never shifted. An unknown zone leaves the clock in UTC.

Calls can override the report: `FormatDate(d, "dddd d MMMM yyyy", "fr")`, `FormatNumber(n, "#,##0.00", "de")`, `FormatCurrency(n, "#,##0.00", "EUR", "de")`.
`ToTimeZone(d, "America/New_York")` converts an instant to that zone's wall-clock time (an unknown zone gives an invalid date).

Date masks: `yyyy` `yy`, `MMMM` `MMM` `MM` `M`, `dddd` `ddd` `dd` `d`, `HH`, `hh` `h`, `mm`, `ss`, `tt` (AM/PM); text in single quotes is copied as is (`"d MMM yyyy 'at' HH:mm"`).
The tables are in `culture.data.json`, shared by every engine, so the output does not depend on the machine's ICU or time-zone database.

## Fonts

Without registering fonts, reports use the PDF base-14 fonts (Helvetica, Times, Courier), which cover Latin text. For
**Bengali, Arabic, Hebrew, Hindi/Indic scripts, CJK, or a brand typeface**, register TrueType/OpenType files with
`addFont` (you read the bytes, the engine never touches the disk). Fonts are subset into the PDF; complex scripts are shaped,
mixed left-to-right / right-to-left lines are reordered, and a character missing from the selected font falls back to another
registered font (or to Helvetica for Latin characters). A font is chosen by the report item's `fontFamily`.
Register a Latin font next to a script font if you want the same typeface for both.

Embedded fonts apply to **PDF**. HTML uses the browser's fonts; Word and Excel use font names.

## Output formats

| Format | Notes |
|---|---|
| HTML | paginated pages, charts and QR codes as inline SVG, images as given |
| PDF | vector charts/QR, JPEG and PNG (with transparency) images, embedded subset fonts |
| XLSX | one worksheet; cross-tabs become numeric cells, charts/images become notes |
| DOCX | text and shapes positioned like the page; charts, QR codes, images and cross-tabs included |

Images must be `data:` URIs or base64 (static or from a field); the engine does no file or network I/O. QR codes hold up to
213 bytes of UTF-8.

## Licensing tiers

The Community tier covers most reports. Features that need a higher tier are listed by `featuresUsed(report, tier)`, which
returns `{ used: [...], unlicensed: [...] }`; pass `tier` in a request to have the engine enforce it. Omit `tier` to skip checks.

## Errors

A failed render throws the SDK's report exception (`ReportException`, `ReportError`, `Error`) with the engine's message, which
names the item or expression at fault. Errors from your data-source callback reach the caller with your message.

## Threads, processes and lifetime

- One engine per process; share it between threads/requests (rendering is thread-safe). Do not call `addFont` while renders run.
- Pre-forking servers (gunicorn `--preload`, PHP-FPM, Node cluster): create the engine **after** the fork, in each worker.
- Dispose the engine on shutdown (`Dispose`/`close`/`with`); leaking one at exit is harmless.
- Rendering is CPU-bound and synchronous. In async runtimes (ASP.NET, Node, asyncio, tokio) run it on a worker thread / pool when reports are large.

## Deploying

- Linux builds target glibc 2.35+ (Ubuntu 22.04, Debian 12, RHEL 9). Alpine/musl is not built; use a Debian/Ubuntu-slim base image.
- Containers need nothing extra: no fonts, no Chromium, no LibreOffice.
- Override the library location with the `RDNEXT_LIB` environment variable (full path) if your platform packaging moves it.
- The native library and the SDK must have the same ABI version; each SDK refuses a mismatched library with a clear error.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "cannot load native library" / `DllNotFoundException` | wrong OS/arch package, or a musl image; set `RDNEXT_LIB`; on .NET Framework make sure `x64\rdnext.dll` / `x86\rdnext.dll` were copied to the output folder |
| PDF shows `?` for non-Latin text | register a font that has those characters (`addFont`) and set the item's `fontFamily` |
| Blank boxes in the PDF | no registered font has that character; add one |
| "connection ... is not registered" | the report's `connection` name must match what you registered; empty means the first registered |
| Dates differ between runs | pass a fixed `now` |
| Output differs between SDKs | it should not for HTML/PDF; report it with the request JSON |

## Security and limits

Reports and data are untrusted input, so both engines enforce the same limits:

- **Expressions**: at most 10,000 characters, 200 levels of nesting, an AST depth of 512, and 10 MB per string result (`Replace` included). Exceeding a limit is an ordinary expression error, never a crash.
- **Links**: `link` values are emitted only for `http`, `https`, `mailto`, `tel`, `#bookmark` and relative URLs. Anything else (`javascript:`, `data:`, `file:` and whitespace-obfuscated forms) is dropped.
- **Styles**: colors, font names and border styles are checked against an allowlist before they reach CSS.
- **Rows**: a data source may return at most 1,000,000 rows. Lower or raise it per request with `"limits": { "maxRows": 50000 }` (TypeScript: `maxRows`).

## Drill-through

An item can open another report: `"drill": { "report": "orders", "parameters": { "Customer": "{Customer}" }, "base": "/viewer/{report}" }`. The engine only builds the link (`/viewer/orders?Customer=Acme%20%26%20Sons`); your viewer decides how to render the target report with those parameters. Without `base` the link is `?report=orders&Customer=...`. Parameters are sorted by name and percent-encoded, and the finished URL passes the same allowlist as `link` (see Security and limits). If an item has both, `link` wins.

## Toggle visibility

Give the item to show or hide an `id`, and point a switch item at it: `{ "type": "text", "text": "Details", "toggle": { "target": "details" } }`. Both items must be in the same section. In the HTML output a click on the switch shows or hides the target, per row, without any script. The target starts hidden unless `"startHidden": false`. The PDF prints the initial state (a hidden target is not drawn); the other formats ignore `toggle`. To show or hide an item from a parameter, use `suppressIf` instead (for example `"suppressIf": "?HideNotes"`).

## Dynamic parameters

A parameter can take its list from a data source: `{ "name": "City", "type": "string", "dynamicValues": { "source": "cities", "labelField": "Name", "valueField": "Id", "dependsOn": ["Country=CountryCode"] } }`. Ask the engine for the list when your form needs it: `engine.parameterOptions({ report, data, parameters: { Country: "BD" } }, "City")` returns `[{ "label": "Dhaka", "value": 1 }, ...]` (Python `parameter_options`, PHP `parameterOptions`, Java/.NET `parameterOptions(requestJson)` with `"parameter"` in the request, Rust `parameter_options`). `dependsOn` lists the parent parameters; `"Country=CountryCode"` means the source column `CountryCode` must equal the chosen `Country`. Until every parent has a value the list is empty, so a form fills a cascade top-down. Rows come from the same data sources as the report (memory, inline, or your host data callback for SQL/REST). The engine only lists values; it does not draw a prompt form.

## Template gallery

`templates/` holds five starting points: `invoice`, `receipt` (80 mm roll, also valid for ESC/POS), `payslip`, `certificate` (A4 landscape) and `id-card` (CR80). `templates/index.json` lists them with a name, size and description. Each file is an ordinary report definition with an `inline` data source of sample rows, so it renders as it is. To use one, copy the file, edit it in the designer (**Templates** menu, or Open), and swap the `inline` data source for a `memory` one (or SQL/REST through your host callback) with the same field names. The invoice, payslip and ID card keep their heading blocks in the page header or the detail band, so they repeat on every page or card.

## Gantt and Sankey charts

**gantt**: `{ "chartType": "gantt", "categoryField": "Task", "valueExpression": "Min(Start)", "endExpression": "Max(End)" }` draws one bar per task from its start to its end. Use `Min`/`Max` when a task has several rows. If the values are dates (epoch milliseconds, above 1e11) the axis is labelled `yyyy-MM-dd`; plain numbers (days, hours) are labelled as numbers.

**sankey**: `{ "chartType": "sankey", "categoryField": "Source", "targetField": "Target", "valueExpression": "Sum(Amount)" }` draws the flow from each source to each target as a ribbon whose width is the amount. A node's height is the larger of what flows in and out, nodes sit in columns by their longest path from a source, and flows that repeat are added up. Rows with a value of zero or less, or whose source equals the target, are skipped. The chart is meant for a handful of nodes; labels do not avoid each other.
