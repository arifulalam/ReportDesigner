// g++ render.cpp -I../../../../crates/rdnext-capi/include -L../../../../target/release -lrdnext -o render
// LD_LIBRARY_PATH=../../../../target/release ./render ../../../../sdk/fixtures/invoice-request.json out.pdf
#include <cstdio>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include "rdnext.h"

int main(int argc, char** argv) {
    if (argc < 3) { std::cerr << "usage: render <request.json> <out.pdf|.html|.xlsx|.docx>\n"; return 2; }
    if (rd_abi_version() != RD_ABI_VERSION) { std::cerr << "ABI mismatch\n"; return 1; }
    std::ifstream in(argv[1], std::ios::binary);
    std::string request((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    std::string out_path = argv[2];
    int format = out_path.size() > 5 && out_path.substr(out_path.size() - 5) == ".html" ? RD_FORMAT_HTML
               : out_path.size() > 5 && out_path.substr(out_path.size() - 5) == ".xlsx" ? RD_FORMAT_XLSX
               : out_path.size() > 5 && out_path.substr(out_path.size() - 5) == ".docx" ? RD_FORMAT_DOCX : RD_FORMAT_PDF;

    RdEngine* engine = rd_engine_new();
    RdBuffer out{};
    int rc = rd_render(engine, request.c_str(), format, /*callback*/ nullptr, /*user*/ nullptr, &out);
    if (rc != 0) {                                         // on failure `out` holds the message (not NUL-terminated)
        std::cerr << "render failed (" << rc << "): " << std::string(reinterpret_cast<char*>(out.data), out.len) << "\n";
        rd_buffer_free(&out); rd_engine_free(engine); return 1;
    }
    std::ofstream(out_path, std::ios::binary).write(reinterpret_cast<char*>(out.data), static_cast<std::streamsize>(out.len));
    std::cout << "wrote " << out_path << " (" << out.len << " bytes)\n";
    rd_buffer_free(&out);                                  // always free returned buffers
    rd_engine_free(engine);
    return 0;
}
