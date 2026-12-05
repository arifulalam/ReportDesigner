<?php
declare(strict_types=1);

namespace ReportDesigner;

/**
 * ReportDesigner for PHP: thin wrapper over the native C ABI (rdnext.h, ABI v1) using ext-ffi.
 * Requires `ffi.enable=1` (or `true`) in php.ini for web requests; the default `preload` only allows FFI in preloaded scripts.
 *
 *   $engine = new ReportEngine(fn(array $ds, array $params): array => $pdo->query(...)->fetchAll(PDO::FETCH_ASSOC));
 *   file_put_contents('invoice.pdf', $engine->renderPdf(['report' => $reportJson, 'parameters' => ['Region' => 'EU']]));
 *
 * One engine per process is enough (PHP-FPM: one per worker). `$request` is either a raw JSON string (sent as is) or an array
 * with `report`, `parameters`, `data`, `subreports`, `now`, `tier`, `grants`; `report`/`subreports` values may be JSON strings.
 */
final class ReportEngine
{
    private const ABI = 1;
    private const HEADER = <<<'H'
typedef struct RdEngine RdEngine;
typedef struct RdSink RdSink;
typedef struct { void *data; size_t len; } RdBuffer;
typedef int (*RdDataCallback)(void *user, const char *datasource_json, const char *params_json, RdSink *sink);
unsigned int rd_abi_version(void);
const char *rd_version(void);
RdEngine *rd_engine_new(void);
void rd_engine_free(RdEngine *engine);
int rd_add_font(RdEngine *engine, const char *data, size_t len, const char *family, RdBuffer *out);
int rd_render(RdEngine *engine, const char *request_json, int format, RdDataCallback callback, void *user, RdBuffer *out);
int rd_features_used(const char *report_json, const char *tier, RdBuffer *out);
void rd_sink_write(RdSink *sink, const char *data, size_t len);
void rd_buffer_free(RdBuffer *buf);
H;

    private static ?\FFI $ffi = null;
    /** @var \FFI\CData|null */
    private $handle;
    /** @var (callable(array,array):array)|null */
    private $dataSource;

    /** @param (callable(array $dataSourceDef, array $params): array)|null $dataSource rows for sql/rest sources */
    public function __construct(?callable $dataSource = null)
    {
        $this->dataSource = $dataSource;
        $this->handle = self::ffi()->rd_engine_new();
    }

    private static function libraryPath(): string
    {
        $env = getenv('RDNEXT_LIB');
        if ($env !== false && $env !== '') {
            return $env;
        }
        $name = PHP_OS_FAMILY === 'Windows' ? 'rdnext.dll' : (PHP_OS_FAMILY === 'Darwin' ? 'librdnext.dylib' : 'librdnext.so');
        $arch = in_array(php_uname('m'), ['aarch64', 'arm64'], true) ? 'arm64' : (PHP_INT_SIZE === 8 ? 'x64' : 'x86');
        $os = strtolower(PHP_OS_FAMILY);
        foreach ([__DIR__ . "/../native/$os-$arch/$name", __DIR__ . "/../native/$name", __DIR__ . "/../../../target/release/$name"] as $p) {
            if (is_file($p)) {
                return $p;
            }
        }
        return $name;
    }

    private static function ffi(): \FFI
    {
        if (self::$ffi === null) {
            if (!extension_loaded('ffi')) {
                throw new ReportException('The PHP FFI extension is not loaded (install/enable ext-ffi).');
            }
            try {
                self::$ffi = \FFI::cdef(self::HEADER, self::libraryPath());
            } catch (\FFI\Exception $e) {
                throw new ReportException('Cannot load the rdnext native library: ' . $e->getMessage() . ' (set RDNEXT_LIB, and ffi.enable=1)');
            }
            if (self::$ffi->rd_abi_version() !== self::ABI) {
                throw new ReportException('rdnext native library ABI ' . self::$ffi->rd_abi_version() . ' does not match this package (expects ' . self::ABI . ')');
            }
        }
        return self::$ffi;
    }

    public static function nativeVersion(): string
    {
        return self::str(self::ffi()->rd_version());
    }

    /** Register a TrueType/OpenType font for embedding (Bengali, Arabic, ...). */
    public function addFont(string $fontBytes, ?string $family = null): void
    {
        $out = self::ffi()->new('RdBuffer');
        $rc = self::ffi()->rd_add_font($this->h(), $fontBytes, strlen($fontBytes), $family, \FFI::addr($out));
        self::take($rc, $out);
    }

    /** @param string|array $request */
    public function renderHtml($request): string
    {
        return $this->render($request, 0);
    }

    /** @param string|array $request  @return string PDF bytes */
    public function renderPdf($request): string
    {
        return $this->render($request, 1);
    }

    /** @param string|array $request  @return string Excel workbook (.xlsx) bytes */
    public function renderXlsx($request): string
    {
        return $this->render($request, 2);
    }

    /** @param string|array $request  @return string Word document (.docx) bytes */
    public function renderDocx($request): string
    {
        return $this->render($request, 3);
    }

    /** @param string|array $request  @return string ESC/POS bytes for a thermal receipt printer (code page 858; send them to the printer unchanged) */
    public function renderEscpos($request): string
    {
        return $this->render($request, 5);
    }

    /** @param string|array $request  @return string Zebra ZPL II bytes for a label printer (one ^XA...^XZ block per page) */
    public function renderZpl($request): string
    {
        return $this->render($request, 7);
    }

    /** @param string|array $request  @return string Eltron/Zebra EPL2 bytes for a label printer (one N...P1 block per page) */
    public function renderEpl($request): string
    {
        return $this->render($request, 8);
    }

    /** The value list of a query-backed or cascading parameter; `parameters` in the request holds the values chosen so far. @param string|array $request  @return array<int, array{label: string, value: mixed}> */
    public function parameterOptions($request, string $parameter): array
    {
        $req = is_string($request) ? json_decode($request, true, 512, JSON_THROW_ON_ERROR) : $request;
        $req['parameter'] = $parameter;
        return json_decode($this->render($req, 6), true, 512, JSON_THROW_ON_ERROR);
    }

    /** @param string|array $request  @return string CSV text (UTF-8, starts with a byte-order mark) */
    public function renderCsv($request): string
    {
        return $this->render($request, 4);
    }

    /** @param string|array $report definition (array or JSON string)  @return array{used: string[], unlicensed: array} */
    public static function featuresUsed($report, ?string $tier = null): array
    {
        $out = self::ffi()->new('RdBuffer');
        $rc = self::ffi()->rd_features_used(is_string($report) ? $report : self::json($report), $tier, \FFI::addr($out));
        return json_decode(self::take($rc, $out), true, 512, JSON_THROW_ON_ERROR);
    }

    public function close(): void
    {
        if ($this->handle !== null) {
            self::ffi()->rd_engine_free($this->handle);
            $this->handle = null;
        }
    }

    public function __destruct()
    {
        $this->close();
    }

    private function h()
    {
        return $this->handle ?? throw new ReportException('engine is closed');
    }

    /** @param string|array $request */
    private function render($request, int $format): string
    {
        $json = is_string($request) ? $request : self::json(self::normalise($request));
        $ffi = self::ffi();
        $callback = null;
        if ($this->dataSource !== null) {
            $provider = $this->dataSource;
            $callback = function ($user, $ds, $params, $sink) use ($provider, $ffi): int {
                try {
                    $rows = $provider(json_decode(self::str($ds), true, 512, JSON_THROW_ON_ERROR), json_decode(self::str($params), true, 512, JSON_THROW_ON_ERROR));
                    $payload = self::json($rows);
                    $ffi->rd_sink_write($sink, $payload, strlen($payload));
                    return 0;
                } catch (\Throwable $e) { // never throw into native code
                    $m = $e->getMessage();
                    $ffi->rd_sink_write($sink, $m, strlen($m));
                    return 1;
                }
            };
        }
        $out = $ffi->new('RdBuffer');
        $rc = $ffi->rd_render($this->h(), $json, $format, $callback, null, \FFI::addr($out));
        return self::take($rc, $out);
    }

    /** an empty PHP array would encode as [] where the engine expects {} */
    private static function normalise(array $r): array
    {
        foreach (['parameters', 'data', 'subreports'] as $k) {
            if (array_key_exists($k, $r) && $r[$k] === []) {
                $r[$k] = new \stdClass();
            }
        }
        foreach (['report'] as $k) {
            if (isset($r[$k]) && is_string($r[$k])) {
                $r[$k] = json_decode($r[$k], false, 512, JSON_THROW_ON_ERROR);
            }
        }
        if (isset($r['subreports']) && is_array($r['subreports'])) {
            foreach ($r['subreports'] as $name => $v) {
                if (is_string($v)) {
                    $r['subreports'][$name] = json_decode($v, false, 512, JSON_THROW_ON_ERROR);
                }
            }
        }
        if (isset($r['now']) && $r['now'] instanceof \DateTimeInterface) {
            $r['now'] = (new \DateTimeImmutable('@' . $r['now']->getTimestamp()))->format('Y-m-d\TH:i:s.v\Z');
        }
        return $r;
    }

    /** PHP FFI turns `const char *` into a string for return values and callback arguments; accept a raw pointer too */
    private static function str($p): string
    {
        return is_string($p) ? $p : \FFI::string($p);
    }

    private static function json($v): string
    {
        return json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE);
    }

    /** copy the native buffer into a PHP string and free it */
    private static function take(int $rc, $out): string
    {
        $bytes = $out->len > 0 ? \FFI::string($out->data, $out->len) : '';
        self::ffi()->rd_buffer_free(\FFI::addr($out));
        if ($rc !== 0) {
            throw new ReportException($bytes);
        }
        return $bytes;
    }
}
