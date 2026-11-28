# reportdesigner/reportdesigner (PHP)

Render **ReportDesigner** reports to PDF, HTML, Excel and Word from PHP: Laravel, Symfony, CodeIgniter, WordPress or plain scripts. The native Rust engine is called through PHP's FFI extension, so no compiler is needed.

```
composer require reportdesigner/reportdesigner
```
PHP 8.0 or newer with `ext-ffi` enabled (`ffi.enable=1` for web servers; see the guide). Native libraries for Windows, Linux (x64, arm64) and macOS are included.

## Quick start

```php
use ReportDesigner\ReportEngine;

$engine  = new ReportEngine();
$request = [
    'report'     => json_decode(file_get_contents('invoice.report.json'), true),
    'parameters' => ['Region' => 'EU'],
    'data'       => ['invoices' => $rows],        // array of associative arrays
];
file_put_contents('invoice.pdf', $engine->renderPdf($request));
$html = $engine->renderHtml($request);
$xlsx = $engine->renderXlsx($request);
$docx = $engine->renderDocx($request);
```
Errors throw `ReportDesigner\ReportException`.

## Data

Pass rows you already have in `data`, or use the ready-made provider on top of PDO (SQL Server via `pdo_sqlsrv`, SQLite, MySQL, PostgreSQL); the report's `@Name` query parameters are bound for you:

```php
use ReportDesigner\{ReportEngine, SqlProvider};

$engine = new ReportEngine(new SqlProvider([
    'main'  => fn() => new PDO('sqlsrv:Server=.;Database=Sales', $user, $pass),
    'local' => new PDO('sqlite:' . __DIR__ . '/cache.db'),
]));
```

## Fonts

Built-in fonts cover Latin text. For other scripts (Bengali, Arabic, Hindi, CJK ...) add a font once at startup; text in the report then uses it, with automatic fallback between fonts:

```php
$engine->addFont(file_get_contents('NotoSansBengali-Regular.ttf'));
```

## What you get

- **Real report features:** bands and groups, running totals and summaries, parameters, expressions, subreports, cross-tabs, charts, barcodes and QR codes, sparklines, images, conditional formatting, page headers and footers.
- **Four outputs from one definition:** HTML, PDF, Excel (.xlsx) and Word (.docx).
- **Real-world text:** embedded subset fonts, Bengali / Arabic / Indic shaping, right-to-left and mixed-direction lines, font fallback.
- **Nothing else to install:** no browser, no LibreOffice, no system fonts, no network access. The engine does not read files; you pass data in.
- **Identical output everywhere:** HTML and PDF are byte-for-byte the same in every language (verified against golden files in CI).
- **Visual designer:** reports are JSON files created in the ReportDesigner designer (runs in any browser), or written by hand.

## Framework guides

Laravel, Symfony, CodeIgniter, WordPress and how to enable FFI on PHP-FPM, Docker and Windows: <https://github.com/arifulalam/ReportDesigner/blob/main/docs/php.md>.


## Other languages

The same engine is available for [.NET](https://www.nuget.org/packages/ReportDesigner), [Node.js](https://www.npmjs.com/package/@syncmachine/reportdesigner), [Python](https://pypi.org/project/reportdesigner/), [Rust](https://crates.io/crates/reportdesigner), Java and PHP, and for any other language through a small C interface. Guides for each language and its frameworks: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>.

## Links

- Documentation: <https://github.com/arifulalam/ReportDesigner/blob/main/docs>
- Source and issues: <https://github.com/arifulalam/ReportDesigner>
- Changelog: <https://github.com/arifulalam/ReportDesigner/blob/main/CHANGELOG.md>

## Licence

Apache-2.0. See `LICENSE`.
