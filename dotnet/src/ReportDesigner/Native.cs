using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

namespace ReportDesigner
{
    [StructLayout(LayoutKind.Sequential)]
    internal struct RdBuffer { public IntPtr Data; public UIntPtr Len; }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    internal delegate int RdDataCallback(IntPtr user, IntPtr datasourceJson, IntPtr paramsJson, IntPtr sink);

    internal static class Native
    {
        private const string Lib = "rdnext";
        internal const int AbiVersion = 1;

        static Native() { NativeLoader.Preload(); }

        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern uint rd_abi_version();
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern IntPtr rd_version();
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern IntPtr rd_engine_new();
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern void rd_engine_free(IntPtr engine);
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern int rd_add_font(IntPtr engine, byte[] data, UIntPtr len, byte[]? family, out RdBuffer output);
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern int rd_render(IntPtr engine, byte[] requestJson, int format, RdDataCallback? callback, IntPtr user, out RdBuffer output);
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern int rd_features_used(byte[] reportJson, byte[]? tier, out RdBuffer output);
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern void rd_sink_write(IntPtr sink, byte[] data, UIntPtr len);
        [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] internal static extern void rd_buffer_free(ref RdBuffer buffer);

        internal static byte[] Utf8Z(string s)
        {
            var b = new byte[Encoding.UTF8.GetByteCount(s) + 1];
            Encoding.UTF8.GetBytes(s, 0, s.Length, b, 0);
            return b;
        }

        internal static string ReadZ(IntPtr p)
        {
            var n = 0;
            while (Marshal.ReadByte(p, n) != 0) n++;
            var b = new byte[n];
            Marshal.Copy(p, b, 0, n);
            return Encoding.UTF8.GetString(b);
        }

        /// copy a native buffer to managed memory and free it
        internal static byte[] Take(ref RdBuffer buf)
        {
            try
            {
                var n = checked((int)buf.Len.ToUInt64());
                var b = new byte[n];
                if (n > 0) Marshal.Copy(buf.Data, b, 0, n);
                return b;
            }
            finally { rd_buffer_free(ref buf); }
        }
    }

    /// Finds rdnext.dll / librdnext.so for the current process bitness. NuGet puts it in runtimes/<rid>/native (SDK-style
    /// projects, .NET Core+) or x86/ x64/ next to the app (.NET Framework, via the package's build/ targets).
    internal static class NativeLoader
    {
        [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr LoadLibrary(string path);

        internal static void Preload()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return; // Linux/macOS: runtimes/<rid>/native is probed by the runtime
            var arch = IntPtr.Size == 8 ? "x64" : "x86";
            var dirs = new List<string>();
            try { dirs.Add(AppContext.BaseDirectory); } catch { }
            try { var l = Assembly.GetExecutingAssembly().Location; if (!string.IsNullOrEmpty(l)) dirs.Add(Path.GetDirectoryName(l)!); } catch { }
            foreach (var d in dirs)
                foreach (var rel in new[] { Path.Combine(arch, "rdnext.dll"), Path.Combine("runtimes", "win-" + arch, "native", "rdnext.dll"), "rdnext.dll" })
                {
                    var p = Path.Combine(d, rel);
                    if (File.Exists(p) && LoadLibrary(p) != IntPtr.Zero) return;
                }
            // fall through: normal DLL search may still find it (PATH, app directory)
        }
    }
}
