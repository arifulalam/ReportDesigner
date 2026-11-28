# ReportDesigner documentation

ReportDesigner turns a **report definition** (a JSON file made in the visual designer) plus **your data** into HTML, PDF,
Excel (`.xlsx`) and Word (`.docx`). One Rust engine sits under every language, so the same report gives the same PDF
everywhere.

Start with [Concepts](concepts.md), then open the page for your language:

| You use | Page | Frameworks covered |
|---|---|---|
| C#, VB.NET, F# | [.NET](dotnet.md) | ASP.NET Core (minimal API, MVC, Razor Pages), ASP.NET Framework (MVC, Web API, WebForms), WinForms, WPF, Windows Service, Azure Functions, console |
| JavaScript / TypeScript (server) | [Node.js](node.md) | Express, Fastify, NestJS, Next.js, AWS Lambda, Electron, scripts; fronts: React, Angular, Vue |
| Python | [Python](python.md) | Django, Django REST Framework, Flask, FastAPI, Celery, Jupyter, scripts |
| PHP | [PHP](php.md) | Laravel, Symfony, CodeIgniter 4 / 3, WordPress, plain PHP |
| Java, Kotlin, Scala | [Java](java.md) | Spring Boot, Jakarta Servlet, Quarkus / Micronaut, plain `main` |
| Rust | [Rust](rust.md) | axum, actix-web, CLI tools, async (tokio) |
| Browser / any web front end | [Browser](browser.md) | WebAssembly engine, hosting the designer, React / Angular / Vue / plain HTML |
| The designer inside your own app | [Embedding](embed.md) | iframe + `postMessage`: load, change, save, hide buttons; any front end |
| Go, Ruby, Dart/Flutter, Swift, C/C++, Delphi, ... | [C ABI](c-abi.md) | anything that can call a C library |
| Writing a new binding | [Adding a language](adding-a-language.md) | the contract every SDK implements |

## What is tested

Runnable examples live in [`examples/`](examples) and were executed against the real library: Express, Flask, FastAPI and
plain PHP (PDF, HTML and XLSX responses), and C++, Go and Ruby through the C ABI (their PDFs are byte-identical to the golden
file). The Rust SDK, its SQLite provider and the golden-file checks run in CI on every push. Snippets for the other frameworks (Laravel, Symfony, CodeIgniter, WordPress, Django, NestJS, Next.js, Spring Boot,
ASP.NET, WinForms/WPF, axum, ...) are written against the SDK APIs shown in each page but are **not** executed in CI; if one
does not work as written, please open an issue with the error.

## Quick facts

- One native library (`rdnext`) per platform: Windows x64/x86, Linux x64/arm64 (glibc 2.35+), macOS arm64/x64. SDK packages bundle all of them.
- No network access, no files read, no system fonts: everything comes from the request and the fonts you register.
- Rendering is synchronous and thread-safe; create one engine per process and reuse it.
- Licence: Apache-2.0.
