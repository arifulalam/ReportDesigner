#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "rdnext.h"

static const char *REQ =
 "{\"report\":{\"version\":\"1.0\",\"name\":\"c-smoke\",\"dataSource\":\"q\","
 "\"dataSources\":[{\"name\":\"q\",\"type\":\"sql\",\"connection\":\"main\",\"query\":\"select Name from t where r=@Region\"}],"
 "\"parameters\":[{\"name\":\"Region\",\"type\":\"string\",\"defaultValue\":\"EU\"}],"
 "\"pageSetup\":{\"size\":\"A4\",\"orientation\":\"portrait\",\"margins\":{\"top\":20,\"right\":20,\"bottom\":20,\"left\":20}},"
 "\"sections\":{\"reportHeader\":{\"height\":0,\"items\":[]},\"pageHeader\":{\"height\":0,\"items\":[]},"
 "\"details\":{\"height\":14,\"items\":[{\"type\":\"field\",\"x\":0,\"y\":0,\"width\":200,\"height\":14,\"value\":\"{Name}\"}]},"
 "\"pageFooter\":{\"height\":0,\"items\":[]},\"reportFooter\":{\"height\":0,\"items\":[]}}},\"now\":\"2026-01-01T00:00:00Z\"}";

static int calls = 0;
static char last_params[256];
static int cb(void *user, const char *ds, const char *params, RdSink *sink) {
  (void)ds; calls++; strncpy(last_params, params, 255);
  if (user && strcmp((const char *)user, "fail") == 0) { const char *m = "database offline"; rd_sink_write(sink, (const uint8_t *)m, strlen(m)); return 7; }
  const char *rows = "[{\"Name\":\"Ada\"},{\"Name\":\"Grace\"}]";
  rd_sink_write(sink, (const uint8_t *)rows, strlen(rows));
  return 0;
}
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); return 1; } } while (0)

int main(void) {
  CHECK(rd_abi_version() == RD_ABI_VERSION);
  RdEngine *e = rd_engine_new();
  RdBuffer out;
  CHECK(rd_render(e, REQ, RD_FORMAT_HTML, cb, NULL, &out) == 0);
  CHECK(out.len > 0 && memmem(out.data, out.len, "Ada", 3) && memmem(out.data, out.len, "Grace", 5));
  CHECK(calls == 1 && strstr(last_params, "\"Region\":\"EU\""));
  rd_buffer_free(&out); CHECK(out.data == NULL);

  CHECK(rd_render(e, REQ, RD_FORMAT_PDF, cb, NULL, &out) == 0);
  CHECK(out.len > 100 && memcmp(out.data, "%PDF-1.4", 8) == 0);
  rd_buffer_free(&out);

  CHECK(rd_render(e, REQ, RD_FORMAT_XLSX, cb, NULL, &out) == 0);
  CHECK(out.len > 100 && memcmp(out.data, "PK\x03\x04", 4) == 0);
  rd_buffer_free(&out);
  CHECK(rd_render(e, REQ, RD_FORMAT_DOCX, cb, NULL, &out) == 0);
  CHECK(out.len > 100 && memcmp(out.data, "PK\x03\x04", 4) == 0);
  rd_buffer_free(&out);

  /* no callback -> clear error, code 1 */
  CHECK(rd_render(e, REQ, RD_FORMAT_HTML, NULL, NULL, &out) == 1);
  CHECK(memmem(out.data, out.len, "host", 4)); rd_buffer_free(&out);
  /* callback failure is propagated with its message */
  CHECK(rd_render(e, REQ, RD_FORMAT_HTML, cb, (void *)"fail", &out) == 1);
  CHECK(memmem(out.data, out.len, "database offline", 16)); rd_buffer_free(&out);
  /* invalid arguments never crash */
  CHECK(rd_render(e, "{not json", RD_FORMAT_HTML, NULL, NULL, &out) == 1); rd_buffer_free(&out);
  CHECK(rd_render(e, REQ, 9, NULL, NULL, &out) == 3); rd_buffer_free(&out);
  CHECK(rd_render(NULL, REQ, 0, NULL, NULL, &out) == 3); rd_buffer_free(&out);
  CHECK(rd_add_font(e, (const uint8_t *)"garbage", 7, NULL, &out) == 1); rd_buffer_free(&out);
  rd_buffer_free(NULL);
  rd_engine_free(e); rd_engine_free(NULL);
  puts("C smoke test OK");
  return 0;
}
