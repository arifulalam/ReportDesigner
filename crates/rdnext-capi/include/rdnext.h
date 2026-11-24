/* ReportDesigner engine — C ABI, version 1. Stable: only additions in minor versions.
 * Strings are UTF-8, NUL-terminated. Calling convention: cdecl (the default C convention).
 * Return codes: 0 ok; 1 error (message in `out`); 2 internal error/panic (message in `out`); 3 invalid argument.
 * On a non-zero return `out` holds a UTF-8 error message (not NUL-terminated; use len). Free every returned buffer
 * with rd_buffer_free. An engine may be used from several threads for rendering at the same time; do not call
 * rd_add_font while a render is running on the same engine. */
#ifndef RDNEXT_H
#define RDNEXT_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

#define RD_ABI_VERSION 1
#define RD_FORMAT_HTML 0
#define RD_FORMAT_PDF 1
#define RD_FORMAT_XLSX 2 /* Excel workbook (.xlsx), added without an ABI change */
#define RD_FORMAT_DOCX 3 /* Word document (.docx) */

typedef struct RdEngine RdEngine;
typedef struct RdSink RdSink;
typedef struct { uint8_t *data; size_t len; } RdBuffer;

/* Fetch rows for a non-inline data source (sql, rest, ...). `datasource_json` is the source definition
 * ({"name","type","connection","query",...}); `params_json` the report parameters in effect for this
 * (sub)report. Write a JSON array of row objects with rd_sink_write and return 0, or write an error message
 * and return non-zero. Never let an exception/longjmp cross this boundary. */
typedef int (*RdDataCallback)(void *user, const char *datasource_json, const char *params_json, RdSink *sink);

uint32_t rd_abi_version(void);
const char *rd_version(void);                 /* static string, do not free */

RdEngine *rd_engine_new(void);
void rd_engine_free(RdEngine *engine);

/* Register a TrueType/OpenType font (copied). family may be NULL to use the name inside the font. */
int rd_add_font(RdEngine *engine, const uint8_t *data, size_t len, const char *family, RdBuffer *out);

/* request_json: see rdnext_core::api. format: RD_FORMAT_*. callback may be NULL. On success `out` is HTML (UTF-8) or the bytes of the PDF / xlsx / docx file. */
int rd_render(RdEngine *engine, const char *request_json, int format, RdDataCallback callback, void *user, RdBuffer *out);

/* {"used":[...],"unlicensed":[{"feature","tier"}]}; tier may be NULL (community). */
int rd_features_used(const char *report_json, const char *tier, RdBuffer *out);

void rd_sink_write(RdSink *sink, const uint8_t *data, size_t len);
void rd_buffer_free(RdBuffer *buf);

#ifdef __cplusplus
}
#endif
#endif
