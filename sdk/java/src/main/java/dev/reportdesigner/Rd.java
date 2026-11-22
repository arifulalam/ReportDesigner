package dev.reportdesigner;

import com.sun.jna.Callback;
import com.sun.jna.IntegerType;
import com.sun.jna.Library;
import com.sun.jna.Native;
import com.sun.jna.Pointer;
import com.sun.jna.Structure;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** JNA binding of rdnext.h (C ABI v1). Internal: use {@link ReportEngine}. */
interface Rd extends Library {
    int ABI_VERSION = 1;
    Rd LIB = load();

    /** size_t */
    class SizeT extends IntegerType {
        private static final long serialVersionUID = 1L;
        public SizeT() { this(0); }
        public SizeT(long v) { super(Native.SIZE_T_SIZE, v, true); }
    }

    @Structure.FieldOrder({"data", "len"})
    class Buf extends Structure {
        public Pointer data;
        public SizeT len = new SizeT();
        public static class ByReference extends Buf implements Structure.ByReference { }
    }

    interface DataCallback extends Callback {
        int invoke(Pointer user, String datasourceJson, String paramsJson, Pointer sink);
    }

    int rd_abi_version();
    String rd_version();
    Pointer rd_engine_new();
    void rd_engine_free(Pointer engine);
    int rd_add_font(Pointer engine, byte[] data, SizeT len, String family, Buf.ByReference out);
    int rd_render(Pointer engine, String requestJson, int format, DataCallback cb, Pointer user, Buf.ByReference out);
    int rd_features_used(String reportJson, String tier, Buf.ByReference out);
    void rd_sink_write(Pointer sink, byte[] data, SizeT len);
    void rd_buffer_free(Buf.ByReference buf);

    static String repoCheckoutLibrary() {
        String os = System.getProperty("os.name", "").toLowerCase();
        String name = os.contains("win") ? "rdnext.dll" : os.contains("mac") ? "librdnext.dylib" : "librdnext.so";
        for (String rel : new String[] {"target/release", "../target/release", "../../target/release", "../../../target/release"}) {
            java.io.File f = new java.io.File(rel, name);
            if (f.isFile()) return f.getAbsolutePath();
        }
        return null;
    }

    static Rd load() {
        Map<String, Object> opts = new HashMap<String, Object>();
        opts.put(Library.OPTION_STRING_ENCODING, "UTF-8");
        String explicit = System.getProperty("rdnext.lib", System.getenv("RDNEXT_LIB"));
        if (explicit == null) explicit = repoCheckoutLibrary(); // development: target/release of a repo checkout
        // JNA also finds <os>-<arch>/rdnext.* inside the jar (linux-x86-64, win32-x86-64, win32-x86, darwin-aarch64, ...)
        Rd lib = Native.load(explicit != null ? explicit : "rdnext", Rd.class, Collections.unmodifiableMap(opts));
        if (lib.rd_abi_version() != ABI_VERSION)
            throw new UnsatisfiedLinkError("rdnext native library ABI " + lib.rd_abi_version() + " does not match this package (expects " + ABI_VERSION + ")");
        return lib;
    }
}
