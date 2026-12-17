# Designer embedding example

Unlike the other folders in `examples/` (which only call the render API), this one shows the **other half**:
embedding the visual designer itself in your own web page, loading a report into it, and reading the edited
report back — the workflow documented in full in [`docs/embed.md`](../../docs/embed.md).

It loads the same sample report the other examples render (`examples/shared/sales.report.json` /
`sales.data.json`), so you can compare: design it here, then render it with any SDK example in this folder.

## Run it

1. Start the designer (in one terminal, from the repository root):

   ```
   npm run dev -w @rdnext/designer
   ```

   This serves it at `http://localhost:5173/` by default. (For a production host instead, run
   `npm run build -w @rdnext/designer` and copy `apps/designer/dist` to your own web server, then pass that
   URL as `?designerUrl=...`, below.)

2. Serve this folder's parent so the relative path to `../shared` resolves (in another terminal, from the
   repository root):

   ```
   npx --yes serve examples -l 4000
   ```

   (Any static file server works — `python -m http.server 4000` from inside `examples/` is just as fine.)

3. Open `http://localhost:4000/designer-embed/index.html`.

4. Click **Load sample report** — the sales register report opens inside the embedded designer, exactly as if
   a user had opened it from your app. Edit anything (move a field, change a colour), then click
   **Get current report** to see the live JSON your host page would save back to its own database or API.

If your designer dev server runs on a different port, open the page with
`?designerUrl=http://localhost:PORT/` instead of editing the file.

## What this demonstrates

- `ReportDesignerFrame('#host', { src })` creates the iframe and the `postMessage` bridge.
- `designer.load(report, { data, parameters })` opens a report with sample data for the live preview.
- `designer.get()` reads back the report currently being edited, for your own "Save" button.
- `designer.onChange` / `designer.onSave` / `designer.onError` are the events a host page reacts to.

See [`docs/embed.md`](../../docs/embed.md) for the full message protocol, hiding toolbar buttons, adding a
font, and the security notes (the designer only accepts messages from the window that embeds it).
