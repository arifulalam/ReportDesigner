# Feature inventory

Nov 20, 2026 · @Ariful Alam

This inventory lists 158 features found in Crystal Reports, SSRS, JasperReports, List & Label and similar engines, plus modern needs. The current plan misses 72 of them, and 33 more are only partly covered.

**Status:** *Prototype* works in the TypeScript reference. *In plan* is listed in `DEVELOPMENT_PLAN.md` but not built. *Partial* means some of it exists or is planned. *New* is missing from the plan.

**Tier** is a suggested edition (Community, Pro, Enterprise); any tier can change later through the feature manifest.

**Seen in:** CR Crystal Reports, L&L List & Label, SSRS SQL Server Reporting Services, JR JasperReports, FR FastReport, AR ActiveReports, DX DevExpress, SS Stimulsoft, TR Telerik. Attributions come from the pages listed under Sources plus general product knowledge, so spot-check them before using them in marketing.

## Must-have gaps, in priority order

These are the missing features that real reports (invoices, statements, labels, receipts) hit first. Each is marked New or Partial in the tables below.

1. **Page-control set.** Repeat group and table headers on every page, print-at-bottom sections, multi-column layout, label sheets, suppress if duplicated, page numbers that reset per group. Community.
2. **Grouping depth.** Group on date intervals and ranges, group selection (filter after grouping), sort groups by an aggregate, running totals with reset rules. Community.
3. **Regional formatting.** Locale-aware currency and digit grouping (including 12,34,567), native digits, time zones, and number-to-words for invoice amounts. Community.
4. **Navigation.** Hyperlinks, bookmarks, drill-through and toggle visibility. Community.
5. **Text engine.** Embedded fonts, complex-script shaping (Bengali, Arabic) and RTL. Already planned for the Rust core; keep it in the first milestone. Community.
6. **Report importers** for Crystal `.rpt`, SSRS `.rdl`, JasperReports `.jrxml` and FastReport `.frx`. This is the biggest migration lever. The `.rpt` format is proprietary, so conversion will likely need Crystal's own runtime on Windows. Pro.
7. **PDF security and e-invoicing.** Encryption, digital signatures, and embedded XML for ZUGFeRD and Factur-X. Pro and Enterprise.
8. **Point-of-sale output.** ESC/POS thermal receipts (58/80 mm) and ZPL/EPL label printers are implemented and Community; dot-matrix text mode is still New and Pro.
9. **Native viewers** for WinForms, WPF, Java, Blazor, React, Angular and Vue. The desktop viewers are essential for your C# goal. Community.
10. **Designer basics.** Field explorer, undo/redo, wizards, validation and linting. Community.
11. **Security hardening.** SSRF and path-traversal guards, render limits, script sandbox, fuzzing. Community.
12. **Template gallery** with invoice, receipt, payslip, certificate, ID card and statement. Community.

## Layout and page control

16 features: 1 prototype, 3 in plan, 3 partial, 9 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Report, page and group headers and footers, details | All | Prototype | Community |
| Multiple sub-sections per band with conditional suppression | CR | In plan | Community |
| Keep together, page break before/after, can grow/shrink | CR, SSRS | Partial | Community |
| Underlay following sections (watermarks) | CR | In plan | Community |
| Multi-column layout (newspaper columns, down-then-across) | CR, SSRS, JR | New | Community |
| Label sheets and mailing labels (templates, offsets, skip labels) | CR, L&L | New | Community |
| Repeat group header or table header on every page | CR, SSRS | New | Community |
| Print at bottom of page (pinned total or footer section) | CR | New | Community |
| Suppress if duplicated, suppress blank sections | CR | Partial | Community |
| Page numbering: reset after group, Page N of M per group | CR | New | Community |
| Different first page, odd/even headers, mirrored margins, duplex | L&L, DX | Prototype | Community |
| Booklet (imposition) printing | L&L, DX | New | Pro |
| Overlay output on an existing PDF (letterhead, pre-printed forms) | L&L | New | Pro |
| Table, matrix and nested tables, side-by-side reports | SSRS, L&L | In plan | Community |
| Master-detail nested regions inside one band | SSRS, JR | New | Community |
| Linked text frames that flow overflow text | L&L | New | Pro |
| Automatic table of contents and alphabetical index | L&L, DX | Partial | Community |

## Items, text and rich content

15 features: 1 prototype, 4 in plan, 5 partial, 5 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Text, field, line, box, image, checkbox, subreport, cross-tab, chart, sparkline | All | Prototype | Community |
| Rich text with an HTML subset, hyperlinks inside text | CR, L&L | Partial | Community |
| Shape objects (ellipse, rounded box, polygon, arrows), gradients | DX, SS | In plan | Community |
| Barcodes: Code 128/39/93, EAN/UPC, ITF, Codabar, MSI, GS1-128, GS1 DataBar, PDF417, DataMatrix, Aztec, MaxiCode, Intelligent Mail, QR (L&L lists 62 types) | CR, L&L | Partial | Community |
| Payment and e-invoice QR codes (EPC, Swiss QR-bill, UPI) | Invoicing practice | New | Pro |
| Gauges, KPI cards, data bars, indicators | SSRS, L&L, DX | In plan | Community |
| Maps (GeoJSON layers, choropleth) | SSRS, L&L | In plan | Pro |
| SVG objects, embedded PDF pages, OLE-style containers | L&L, CR | New | Pro |
| Calendar object | L&L | New | Community |
| Images: SVG, WebP, TIFF, DPI downsampling, blob fields, URL fetch with an allowlist | All | Partial | Community |
| Fonts: embedding, subsetting, fallback chains, complex-script shaping, RTL and bidi | L&L | Partial | Community |
| Text fit: shrink-to-fit, rotation, vertical text, letter and line spacing, hyphenation, justification | DX, L&L | New | Community |
| Conditional formatting on every property, style rules | All | In plan | Community |
| Chart types: bar, line, area, pie, donut, scatter, bubble, radar, funnel, stock, box, histogram, heatmap, treemap, sankey, waterfall, Gantt, range | L&L, SSRS | Partial | Community |
| Chart extras: dual axes, trend lines, annotations, script-driven charts, tooltips | L&L, DX | New | Pro |

## Data access and shaping

19 features: 1 prototype, 6 in plan, 7 partial, 5 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| SQL Server, MySQL, PostgreSQL, Oracle, SQLite | All | In plan | Community |
| MS Access, DB2, Firebird, MariaDB, OpenEdge through ODBC or OLE DB | CR, L&L | In plan | Community |
| MongoDB, Firebase/Firestore, Redis, Cassandra, Cosmos DB, CouchDB, Elasticsearch | L&L | Partial | Community |
| REST, GraphQL, OData, gRPC, SOAP, SharePoint lists | L&L, SSRS | Partial | Community |
| Files: CSV, Excel, JSON, XML, Parquet, fixed-width text | CR, L&L | Partial | Community |
| In-memory host objects (DataTable, POCO, arrays, collections) | All | Prototype | Community |
| Stored procedures, command objects and custom SQL, SQL expressions, safe parameter binding | CR | In plan | Community |
| Table links and join types (inner, left, right, full) across sources | CR, SSRS | Partial | Community |
| Record selection and group selection (filter after grouping) | CR | Partial | Community |
| Push-down of grouping, sorting, filtering and Top N to the database | CR | New | Pro |
| Lookups across datasets (Lookup, MultiLookup, LookupSet) | SSRS | New | Community |
| Shared data sources and shared datasets, connection templates | SSRS, JR | New | Pro |
| Calculated fields, computed columns, union, pivot and unpivot at dataset level | SSRS, AR, DX | New | Pro |
| Hierarchical data: recursive groups, parent-child trees, org charts | SSRS, JR | New | Community |
| Semantic layer: named datasets, relationships, measures | BI tools | In plan | Pro |
| Large data: streaming cursors, paging to disk, spill to temp files | JR | Partial | Community |
| Saved data and cached snapshots | CR, SSRS | In plan | Pro |
| Connection secrets: vault, environment placeholders, TLS, Kerberos and Windows authentication | All | Partial | Community |
| Live data: WebSocket datasets, auto-refresh | Modern | In plan | Pro |

## Grouping, summaries and cross-tabs

13 features: 3 prototype, 0 in plan, 5 partial, 5 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Unlimited nested groups with ascending and descending sort | CR | Prototype | Community |
| Group on date intervals (day, week, month, quarter, year) and on numeric or alphabetic ranges | CR | New | Community |
| Sort groups by an aggregate, or keep original order | CR | New | Community |
| Top N and Bottom N groups with an "Others" bucket | CR, SSRS | Partial | Community |
| Summaries: Sum, Avg, Count, DistinctCount, Min, Max, StdDev, Variance, Median, NthLargest, weighted average | CR | Prototype | Community |
| Running totals with evaluate and reset conditions (per record, group or formula) | CR | Partial | Community |
| Percent of total, rank, previous and next row values, row number | CR, SSRS | Partial | Community |
| Cross-tab: row and column groups, subtotals, grand totals, percent of total, hidden rows and columns | CR, SSRS | Partial | Community |
| Cross-tab cell formatting, conditional styles, drill-down in cells, running totals | CR | New | Pro |
| Date-part and custom-range grouping in cross-tabs | CR | New | Community |
| Pivot grids with interactive expand and collapse | DX, L&L | New | Pro |
| Variables that reset per group, shared variables across subreports | CR | Partial | Community |
| Subreports: linked, on-demand, value and parameter passing | CR | Prototype | Community |

## Formulas, functions and regional formats

15 features: 2 prototype, 4 in plan, 0 partial, 9 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Expression language with fields, parameters, operators and conditionals | All | Prototype | Community |
| Crystal syntax and Basic syntax compatibility modes | CR | New | Pro |
| Evaluation time control (before reading, while reading, while printing records) | CR | New | Community |
| String, math, date and aggregate function library | All | Prototype | Community |
| Switch, Choose, ranges ("1 to 10"), arrays, regular expressions | CR, SSRS | New | Community |
| Previous(), Next(), OnFirstRecord, RecordNumber, GroupNumber, PrintDate, DataDate | CR | New | Community |
| Financial functions (PV, FV, NPV, IRR, PMT, depreciation) | CR, SSRS | New | Pro |
| Number to words (currency in words, lakh and crore, Bangla and English) | Invoicing practice | New | Community |
| Locale-aware formatting: currency, digit grouping (1,234,567 and 12,34,567), native digits, Hijri and Bangla calendars | CR, L&L | New | Community |
| Time zones and a report-level culture setting | SSRS | New | Community |
| User-defined functions and libraries (reusable, versioned) | CR, L&L | In plan | Pro |
| JavaScript expression mode and sandboxed script hooks | L&L, SSRS | In plan | Pro |
| Variables: local, global and shared, with initialisers | CR | In plan | Community |
| Formula editor with syntax highlighting, autocomplete, validation and a debugger | CR, L&L | New | Community |
| AI formula assistant | L&L | In plan | Pro |

## Parameters, interactivity and viewer

16 features: 0 prototype, 6 in plan, 4 partial, 6 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Static, query-backed, cascading, multi-value, range and optional parameters | CR, SSRS | Partial | Community |
| Parameter prompt UI: dropdown, date picker, multi-select, validation, hidden parameters | SSRS | Partial | Community |
| Interactive sort and drill-down (expand and collapse groups) | CR, SSRS, L&L | In plan | Community |
| Toggle visibility driven by items or parameters | SSRS | New | Community |
| Drill-through to another report, a URL, an email or a bookmark | CR, SSRS | In plan | Community |
| Hyperlinks (URL, mailto, in-document) on any item | CR, L&L | New | Community |
| Bookmarks, document map and outline navigation | SSRS, CR | In plan | Community |
| Viewer: search, zoom, thumbnails, page navigation, text selection | All | Partial | Community |
| Report alerts (conditional messages in the viewer) | CR | In plan | Community |
| Viewer components: React, Angular, Vue, Blazor, WinForms, WPF, Java Swing and JavaFX, MAUI | L&L | New | Community |
| Saved viewer state, favourites, per-user parameter defaults | CR, SSRS | New | Pro |
| Print dialog, silent printing, printer selection, tray and duplex control | L&L | Partial | Community |
| Export and email from the viewer | All | New | Community |
| Responsive HTML for mobile, touch gestures | SSRS | In plan | Community |
| Side-by-side reports and expandable regions in the viewer | L&L | New | Pro |
| Accessibility: keyboard navigation and screen-reader semantics in the viewer | Modern | In plan | Community |

## Output and delivery

18 features: 1 prototype, 5 in plan, 4 partial, 8 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| PDF with embedded fonts, subsetting, links and bookmarks | All | Partial | Community |
| PDF/A (1b, 2, 3) and PDF/UA tagged PDF | L&L | In plan | Pro |
| PDF security: encryption, permissions, passwords | L&L, SS | New | Pro |
| Digital signatures and timestamps (PAdES) | L&L, FR | New | Enterprise |
| PDF attachments and hybrid e-invoices (ZUGFeRD, Factur-X, XRechnung) | Invoicing practice | New | Pro |
| PDF form fields (AcroForm) | Common | New | Pro |
| HTML, paginated and continuous | All | Prototype | Community |
| Excel: data-only and formatted, formulas, grouping outline, freeze panes, multiple sheets | All | In plan | Community |
| Word (DOCX) | L&L, CR | Partial | Community |
| PowerPoint (PPTX), RTF | L&L, CR | New | Pro |
| OpenDocument (ODT, ODS) | JR | New | Pro |
| Images: PNG, JPEG, BMP, multipage TIFF, SVG, EMF | L&L | Partial | Community |
| CSV, JSON, XML, plain text | All | In plan | Community |
| Point-of-sale and label output: ESC/POS thermal (58/80 mm), ZPL and EPL | CR (text) | Partial | Community |
| Dot-matrix text mode | CR (text) | New | Pro |
| XPS | L&L | New | Pro |
| Delivery by email (SMTP, Microsoft Graph), S3, Azure Blob, Google Drive, SharePoint, WebDAV, FTP/SFTP | L&L, SSRS | In plan | Pro |
| Merge many reports into one document (report books) with continuous page numbers | FR, DX | New | Pro |
| Mail merge: one document per record, batch generation | All | Partial | Community |
| Streaming, memory limits, page-range export, cancel | JR | In plan | Community |

## Designer experience and migration

19 features: 1 prototype, 7 in plan, 0 partial, 11 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Drag-and-drop WYSIWYG, rulers, guides, snapping, z-order, zoom | All | In plan | Community |
| Field explorer, report explorer tree, property grid | All | New | Community |
| Undo and redo, copy and paste across reports, format painter | L&L, DX | New | Community |
| Wizards: standard report, cross-tab, chart, labels | CR, L&L | New | Community |
| Live preview with sample or live data | All | In plan | Community |
| Style sheets, themes, design schemes, master reports and templates | L&L, SS | In plan | Community |
| Report parts library (reusable fragments) | SSRS | In plan | Pro |
| Web designer embeddable in customer apps (end-user design) | L&L, SS, DX | In plan | Pro |
| Desktop designer on Windows, macOS and Linux | CR (Windows only) | In plan | Community |
| Import Crystal Reports `.rpt` files | CR | New | Pro |
| Import SSRS `.rdl`/`.rdlc`, JasperReports `.jrxml`, FastReport `.frx` | FR, AR | New | Pro |
| Report validation and linting, missing-field warnings | Modern | New | Community |
| Expression debugger and data watch window | Modern | New | Pro |
| Localised designer UI (for example Bangla, Arabic) and RTL layout | L&L | New | Community |
| Collaboration: comments, multi-user editing, version history, diff | Modern | New | Enterprise |
| Report-as-code: JSON definition, programmatic builders, git-friendly diffs | Modern | In plan | Community |
| Template gallery: invoice, receipt, payslip, certificate, ID card, statement | All | New | Community |
| Accessibility of the designer itself (keyboard, screen reader) | Modern | New | Community |
| Automated visual regression tests for reports (golden files) | Modern | Prototype | Community |

## Server, security and operations

17 features: 0 prototype, 6 in plan, 4 partial, 7 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Scheduling (cron and event-driven), distribution, bursting | All servers | In plan | Enterprise |
| Subscriptions: user self-service and data-driven | SSRS | New | Enterprise |
| Report catalog: folders, versioning, rollback, linked reports | SSRS | In plan | Enterprise |
| Permissions: roles, folder and item security, SSO (OIDC, SAML), LDAP and Active Directory, API keys | All servers | Partial | Enterprise |
| Row-level security and per-tenant data routing | DX | In plan | Enterprise |
| Audit log, usage analytics, execution history | All servers | In plan | Enterprise |
| Job queue: priorities, concurrency limits, timeouts, cancel, retry with failure alerts | All servers | New | Enterprise |
| Render worker scale-out, stateless workers, high availability | All servers | In plan | Enterprise |
| Caching: snapshots, cache by parameters, invalidation | SSRS | In plan | Enterprise |
| REST API with OpenAPI spec, webhooks, command-line render tool | Modern | Partial | Pro |
| Docker and Kubernetes images, Windows service and IIS, Linux packages, air-gapped installer | Modern | New | Pro |
| Observability: logs, metrics, OpenTelemetry traces, health checks | Modern | New | Pro |
| Secrets vault, encrypted connection strings, data masking | Modern | New | Enterprise |
| Multi-tenancy with per-tenant branding | DX | Partial | Enterprise |
| Licensing: offline signed keys, seat, server and OEM licences, trial mode | All | Partial | Not applicable |
| Embedding: iframe with JWT, SSO pass-through, theming | SS | New | Pro |
| Mobile viewer apps | SSRS | New | Pro |

## Quality, standards and compliance

10 features: 1 prototype, 1 in plan, 1 partial, 7 new.

| Feature | Seen in | Status | Tier |
| --- | --- | --- | --- |
| Deterministic, pixel-identical output across platforms | Modern | Prototype | Community |
| Script sandbox: no file or network access, CPU and memory limits | Modern | Partial | Community |
| SSRF and path-traversal protection for URL, file and image sources | Modern | New | Community |
| Limits on pages, rows and render time per request | Modern | New | Community |
| Fuzzing and hardening against malformed definitions | Modern | New | Community |
| SBOM, signed releases, reproducible builds | Modern | New | Community |
| WCAG 2.1 AA HTML output and PDF/UA | L&L | In plan | Pro |
| Font licensing: bundle only open-licensed fonts, configurable fallback | Modern | New | Community |
| Performance benchmarks and budgets for large reports (for example 100,000 rows) | JR | New | Community |
| Backward-compatible schema versioning with migrations | All | New | Community |

## Sources

Pages opened for this inventory, checked 2026-11-20:

- [SAP Crystal Reports product page](https://www.sap.com/products/data-cloud/crystal-reports.html): drag-and-drop design, grouping, parameters, barcodes, dynamic images, export to over a dozen formats, free viewer. It does not list charts, cross-tabs, subreports or formulas.
- [combit List & Label reporting tools comparison](https://combit.com/reporting-tools-comparison): the designer, viewer, chart, barcode, export, data source, scripting and localisation features used for the List & Label attributions.
- [Bold Reports blog on paginated reporting tools](https://www.boldreports.com/blog/?p=113423): one-line positioning of SSRS, Jaspersoft, Stimulsoft, Telerik, DevExpress, FastReport and ActiveReports; no feature detail.

Crystal Reports features beyond the product page (running totals, group selection, print at bottom, suppress if duplicated, evaluation time), and attributions to SSRS, JasperReports, FastReport, ActiveReports, DevExpress, Stimulsoft and Telerik, come from general product knowledge rather than a page opened here.
