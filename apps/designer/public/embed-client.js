/* ReportDesigner embedding helper (protocol v2). Plain browser JS, no dependencies.
 *
 *   <div id="host" style="height:100vh"></div>
 *   <script src="https://YOUR-DESIGNER-HOST/embed-client.js"></script>
 *   <script>
 *     const designer = new ReportDesignerFrame('#host', { src: 'https://YOUR-DESIGNER-HOST/' });
 *     await designer.ready;
 *     designer.load(reportJson, { data: {...}, parameters: {...} });
 *     designer.onChange = ({ report, dirty }) => ...;
 *     designer.onSave = (doc) => fetch('/api/reports', { method: 'PUT', body: JSON.stringify(doc.report) });
 *     const doc = await designer.get();     // { report, data, parameters, subreports, fileName }
 *   </script>
 */
(function (root) {
  function ReportDesignerFrame(target, options) {
    var o = options || {};
    var container = typeof target === 'string' ? document.querySelector(target) : target;
    if (!container) throw new Error('ReportDesignerFrame: container not found');
    var src = o.src || './';
    var url = new URL(src, location.href);
    var origin = url.origin;
    // the designer only talks to the origin that embeds it: tell it ours
    url.searchParams.set('origin', location.origin === 'null' ? '' : location.origin);
    if (location.origin === 'null') url.searchParams.delete('origin');
    var frame = document.createElement('iframe');
    frame.src = url.toString();
    frame.title = o.title || 'Report designer';
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
    frame.allow = 'clipboard-read; clipboard-write';
    container.appendChild(frame);
    var self = this, pending = {}, seq = 0, resolveReady;
    self.frame = frame;
    self.onChange = null; self.onSave = null; self.onError = null;
    self.ready = new Promise(function (r) { resolveReady = r; });

    function send(msg, transfer) { frame.contentWindow.postMessage(Object.assign({ v: 2 }, msg), origin, transfer || []); }
    function onMessage(e) {
      if (e.source !== frame.contentWindow || e.origin !== origin) return;
      var m = e.data; if (!m || typeof m.type !== 'string') return;
      if (m.type === 'rd:ready') resolveReady(self);
      else if (m.type === 'rd:change' && self.onChange) self.onChange({ report: m.report, dirty: !!m.dirty });
      else if (m.type === 'rd:save' && self.onSave) self.onSave({ report: m.report, data: m.data, parameters: m.parameters, subreports: m.subreports, fileName: m.fileName });
      else if (m.type === 'rd:result' && pending[m.id]) { pending[m.id].resolve(m); delete pending[m.id]; }
      else if (m.type === 'rd:error') {
        if (m.id && pending[m.id]) { pending[m.id].reject(new Error(m.message)); delete pending[m.id]; }
        else if (self.onError) self.onError(new Error(m.message));
      }
    }
    window.addEventListener('message', onMessage);

    /** Open a report definition. options: { data, parameters, subreports, fileName } */
    self.load = function (report, opts) {
      return self.ready.then(function () { send(Object.assign({ type: 'rd:load', report: report }, opts || {})); });
    };
    /** Resolves with the report being edited: { report, data, parameters, subreports, fileName } */
    self.get = function () {
      return self.ready.then(function () {
        return new Promise(function (resolve, reject) {
          var id = 'g' + (++seq); pending[id] = { resolve: resolve, reject: reject };
          send({ type: 'rd:get', id: id });
          setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('designer did not answer')); } }, 10000);
        });
      });
    };
    /** Hide toolbar buttons: any of new, templates, wizards, open, save, pdf, xlsx, docx, font, plus the json side tab */
    self.hide = function (names) { return self.configure({ hide: names }); };
    /**
     * Generic UI configuration: any of `hide` (see above), `brand` ({ name?, logoUrl? }), `theme` (a map of
     * CSS custom-property names, without their leading `--`, to colors), `icons` (a map of toolbox item type
     * to a replacement glyph), `footer` ({ text, url? } or null to remove one). Fields left out keep whatever
     * was configured before; this call only changes the fields you pass.
     */
    self.configure = function (cfg) { return self.ready.then(function () { send(Object.assign({ type: 'rd:configure' }, cfg)); }); };
    /** Embed a font (ArrayBuffer of a .ttf/.otf) for PDF output */
    self.addFont = function (buffer) { return self.ready.then(function () { send({ type: 'rd:font', bytes: buffer }); }); };
    self.destroy = function () { window.removeEventListener('message', onMessage); frame.remove(); };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { ReportDesignerFrame: ReportDesignerFrame };
  else root.ReportDesignerFrame = ReportDesignerFrame;
})(typeof window !== 'undefined' ? window : this);
