# Examples

One small program per language. Each reads the same report (`shared/sales.report.json`) and data (`shared/sales.data.json`), renders
it to **PDF, HTML, Excel, Word and CSV** into an `out/` folder, and prints the file sizes. They install the **published 0.6.0** packages,
so they also check the releases themselves.

The sample report is a sales register for 36 invoices: grouped by region with a repeating group header and subtotals, a running total
column, conditional colouring (amounts over 10,000 in red), a QR code with a link, a bookmark per region (open the PDF's bookmarks
panel), the grand total written in words (`NumberToWords`, English and lakh/crore), and a bar and a donut chart. Two parameters:
`Region` (blank = all) and `MinAmount` (default 500).

| Folder | Needs | Run |
|---|---|---|
| `node` | Node 18+ | `npm install` then `npm start` |
| `python` | Python 3.8+ | `python -m pip install -r requirements.txt` then `python render.py` |
| `php` | PHP 8.0+ with `ext-ffi`, Composer | `composer install` then `php -d ffi.enable=1 render.php` |
| `java` | JDK 11+, Maven | `mvn compile exec:java` |
| `dotnet` (C#) | .NET SDK 8 or newer | `dotnet run` |
| `dotnet-vb` (VB.NET) | .NET SDK 8 or newer | `dotnet run` |
| `rust` | stable Rust | `cargo run` |

Every program accepts the two parameters as optional arguments, for example only region South with amounts of at least 1000:

```
node render.mjs South 1000          python render.py South 1000        php -d ffi.enable=1 render.php South 1000
mvn compile exec:java -Dexec.args="South 1000"      dotnet run -- South 1000      cargo run -- South 1000
```

Run each program from inside its own folder (the programs look for `../shared`).

These seven all call the **render** API against the *finished* report JSON. For the other half of the
workflow — embedding the **visual designer** itself in your own page, so a user can open and edit that same
report — see [`designer-embed/`](designer-embed/README.md).

**Maven in PowerShell** splits `-Dexec.args=...` at the dot ("Unknown lifecycle phase .args=..."). Quote the whole option instead:
`mvn compile exec:java "-Dexec.args=South 1000"` (in `cmd.exe` and Linux/macOS shells the form above works as written).

## What to check

- The PDF is **byte-identical** from every language when the arguments are the same (the programs fix `now`, so the date does not
  change). A quick way to see it: compare `sales.pdf` from two folders with `fc /b` (Windows) or `cmp`.
- Open `sales.pdf`: two pages, the bookmarks panel lists "Sales register" and the four regions, the QR code is clickable.
- Open `sales.xlsx` / `sales.docx` in Excel / Word, and `sales.csv` in Excel (UTF-8, opens correctly).
- With `South 1000` the PDF has one region and a smaller grand total.

## Notes

- **PHP**: if it says FFI is disabled, set `ffi.enable=1` in `php.ini` (and make sure `extension=ffi` is on); `-d ffi.enable=1` does it for one run.
- **.NET**: the project targets `net8.0` and `RollForward=Major`, so a newer SDK/runtime also works. On .NET Framework 4.x use the same code in a
  console project that references the `ReportDesigner` NuGet package.
- **Java**: the jar carries the native library for Windows, Linux and macOS; JNA is pulled in by Maven.
- **Bangla and other scripts** in PDF output need a font: call `addFont(bytes)` once at start-up with a TTF that has the glyphs
  (for example Noto Sans Bengali); the sample data is Latin, so no font is needed here. The CSV and HTML outputs need nothing.
- The Java, .NET and VB programs build the request JSON by joining the two JSON files, so they need no JSON library; use a real
  JSON serializer in your own code, and see `docs/<language>.md` for the typed request APIs.
- More: `docs/examples` has web-server examples (Express, Flask, FastAPI, plain PHP) and C ABI examples (C++, Go, Ruby).
