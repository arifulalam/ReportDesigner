# Embedding the designer in your own web app

The designer is a static web app. You can host it anywhere (any web server, S3, Nginx, an ASP.NET `wwwroot` folder) and put it in an
`<iframe>` of your own page, then load and save reports with `postMessage`. This works from any front end (plain HTML, React,
Angular, Vue, Blazor, server-rendered pages) and any back end, because the report is just JSON.

## 1. Host the designer

```
npm ci
npm run build -w @rdnext/designer        # output: apps/designer/dist
npm run wasm -w @rdnext/designer         # optional, once the Rust WebAssembly engine is built: adds PDF fonts, Excel, Word
```
Copy `apps/designer/dist` to your web server. Check that `https://YOUR-HOST/designer/embed-demo.html` opens a page with the
designer inside it. That page is a working example of everything below.

## 2. Use it from your page

```html
<div id="host" style="height: 100vh"></div>
<script src="https://YOUR-HOST/designer/embed-client.js"></script>
<script>
  const designer = new ReportDesignerFrame('#host', { src: 'https://YOUR-HOST/designer/' });

  // open a report (a definition, or a whole render request); data and parameters are optional and used for the preview
  const report = await (await fetch('/api/reports/42')).json();
  designer.load(report, { data: { invoices: sampleRows }, parameters: { Region: 'EU' } });

  designer.hide(['open', 'new']);                       // your app owns file handling: hide those buttons
  designer.onChange = ({ report, dirty }) => { saveButton.disabled = !dirty; };
  designer.onSave = ({ report }) => fetch('/api/reports/42', {   // the designer's Save button calls this (no download)
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) });

  const current = await designer.get();                 // { report, data, parameters, subreports, fileName } on demand
</script>
```

| Call | What it does |
|---|---|
| `new ReportDesignerFrame(container, { src })` | creates the iframe |
| `designer.ready` | a promise that resolves when the designer has started |
| `designer.load(report, { data, parameters, subreports, fileName })` | opens a report |
| `designer.get()` | resolves with the report currently being edited |
| `designer.hide([...])` | hides toolbar buttons: `new`, `open`, `save`, `pdf`, `xlsx`, `docx`, `font` |
| `designer.addFont(arrayBuffer)` | embeds a font for PDF preview/export (needs the WebAssembly engine) |
| `designer.onChange` | called (after a short pause) when the report changes: `{ report, dirty }` |
| `designer.onSave` | called when the user presses Save: `{ report, data, parameters, subreports, fileName }` |
| `designer.onError` | called when the designer rejects a message, for example a file that is not a report |
| `designer.destroy()` | removes the iframe and the listeners |

React: create the frame in an effect and call `destroy()` in its cleanup.
```jsx
useEffect(() => {
  const d = new ReportDesignerFrame(ref.current, { src: '/designer/' });
  d.load(report); d.onSave = (doc) => save(doc.report);
  return () => d.destroy();
}, []);
```

Then render the saved report on your server with the SDK for your language, using the JSON you stored.

## 3. The message protocol (for hosts that do not use the helper)

Every message is an object with `type` starting `rd:` and `v: 1`.

| Direction | Message | Fields |
|---|---|---|
| designer to host | `rd:ready` | `protocol` (sent once at start; contains no document data) |
| host to designer | `rd:load` | `report`, optional `data`, `parameters`, `subreports`, `fileName` |
| host to designer | `rd:get` | `id` (answered by `rd:result` with the same `id`) |
| host to designer | `rd:configure` | `hide`: array of button names |
| host to designer | `rd:font` | `bytes`: an `ArrayBuffer` |
| designer to host | `rd:change` | `report`, `dirty` |
| designer to host | `rd:save` | `report`, `data`, `parameters`, `subreports`, `fileName` |
| designer to host | `rd:result` | `id`, `report`, `data`, `parameters`, `subreports` |
| designer to host | `rd:error` | `message`, optional `id` |

## Security

- The designer reads messages only from the window that embeds it. Pass your own origin and it ignores all others:
  `src: 'https://YOUR-HOST/designer/?origin=https://your-app.example'` (the helper does this for you).
- Replies containing the report go only to that origin. Without an `origin`, the designer trusts the origin of the first message it receives from its parent.
- The report and data are only ever sent to the embedding page; the designer makes no network requests of its own.
- Serve the designer from a host you control. Use a `Content-Security-Policy: frame-ancestors https://your-app.example` header on it so that no other site can embed it.
