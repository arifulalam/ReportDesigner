// CGO_CFLAGS=-I../../../../crates/rdnext-capi/include CGO_LDFLAGS=-L../../../../target/release \
//   LD_LIBRARY_PATH=../../../../target/release go run . ../../../../sdk/fixtures/invoice-request.json out.pdf
package main

/*
#cgo LDFLAGS: -lrdnext
#include <stdlib.h>
#include "rdnext.h"
*/
import "C"

import (
	"fmt"
	"os"
	"strings"
	"unsafe"
)

// Render returns the bytes of the document; format is C.RD_FORMAT_HTML / PDF / XLSX / DOCX.
func Render(engine *C.RdEngine, requestJSON string, format C.int) ([]byte, error) {
	req := C.CString(requestJSON)
	defer C.free(unsafe.Pointer(req))
	var out C.RdBuffer
	rc := C.rd_render(engine, req, format, nil, nil, &out)
	defer C.rd_buffer_free(&out)
	data := C.GoBytes(unsafe.Pointer(out.data), C.int(out.len))
	if rc != 0 {
		return nil, fmt.Errorf("render failed (%d): %s", int(rc), string(data))
	}
	return data, nil
}

func main() {
	if len(os.Args) < 3 {
		fmt.Println("usage: main <request.json> <out.pdf|.html|.xlsx|.docx>")
		os.Exit(2)
	}
	request, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	engine := C.rd_engine_new()
	defer C.rd_engine_free(engine)

	format := C.int(C.RD_FORMAT_PDF)
	switch {
	case strings.HasSuffix(os.Args[2], ".html"):
		format = C.RD_FORMAT_HTML
	case strings.HasSuffix(os.Args[2], ".xlsx"):
		format = C.RD_FORMAT_XLSX
	case strings.HasSuffix(os.Args[2], ".docx"):
		format = C.RD_FORMAT_DOCX
	}
	data, err := Render(engine, string(request), format)
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(os.Args[2], data, 0o644); err != nil {
		panic(err)
	}
	fmt.Printf("wrote %s (%d bytes)\n", os.Args[2], len(data))
}
