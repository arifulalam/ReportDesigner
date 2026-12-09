# PHP

Package `reportdesigner/reportdesigner` (PHP 8.0+). It calls the native library through PHP's **FFI** extension, so it needs
`ext-ffi` and `ffi.enable` set (see "Enabling FFI"). No compiler, no other extensions.

```
composer require reportdesigner/reportdesigner
```
Until the package is on Packagist, add the repository to `composer.json` as a `vcs`/`path` repository.

## Minimal use  (tested: `docs/examples/php-plain`)

```php
use ReportDesigner\ReportEngine;

$engine  = new ReportEngine();                                        // one per process / request worker
$request = [
    'report'     => json_decode(file_get_contents('invoice.report.json'), true),
    'parameters' => ['Region' => 'EU', 'MinAmount' => 500],
    'data'       => ['invoices' => $rows],                            // array of associative arrays
    // 'now'     => '2026-11-26T09:00:00Z',                           // optional, for reproducible output
];
file_put_contents('invoice.pdf', $engine->renderPdf($request));      // binary string
$html = $engine->renderHtml($request);
$xlsx = $engine->renderXlsx($request);
$docx = $engine->renderDocx($request);
```
`$request` may also be a JSON string. `DateTimeInterface` values and nested arrays in rows/parameters are converted.
Errors throw `ReportDesigner\ReportException`.

## Enabling FFI

| Where PHP runs | Setting |
|---|---|
| CLI (artisan, cron, workers) | works with the default `ffi.enable=preload` in the CLI; or pass `-d ffi.enable=1` |
| PHP-FPM / Apache mod_php | set `ffi.enable=1` in `php.ini` (or a pool file), then reload. Do this only for pools that run your own code |
| Docker | `docker-php-ext-install ffi` (official image) and `echo 'ffi.enable=1' > /usr/local/etc/php/conf.d/ffi.ini`; use a Debian-based image, not Alpine |
| Windows (XAMPP, IIS) | uncomment `extension=ffi` and set `ffi.enable=1` in `php.ini` |
| Shared hosting | usually cannot enable FFI. Run the engine as a small separate service (any language page) and call it over HTTP, or use a VPS/container |

Check with `php -r 'var_dump(extension_loaded("ffi"), ini_get("ffi.enable"));'`.

## Data from a database

Ready-made provider on top of PDO (SQL Server via `pdo_sqlsrv`, SQLite, MySQL, PostgreSQL, ...):

```php
use ReportDesigner\{ReportEngine, SqlProvider};

$engine = new ReportEngine(new SqlProvider([
    'main'  => fn() => new PDO('sqlsrv:Server=.;Database=Sales', $user, $pass),   // factory, or a PDO instance
    'local' => new PDO('sqlite:' . __DIR__ . '/cache.db'),
]));
```
The report's `connection` picks the entry (empty = the first). `@Name` in the query binds the report parameter `Name`.
Or pass rows you already have in `data`. A custom callback: `new ReportEngine(fn(array $ds, array $params): array => $rows)`.

Ready-made REST source (stdlib only, via `file_get_contents`/streams — no ext-curl required):

```php
use ReportDesigner\{ReportEngine, RestProvider};

$engine = new ReportEngine(new RestProvider(['main' => 'https://api.example.com/']));
```
`query` is a path joined onto the base URL (or a full URL), with `@Name` tokens replaced by the URL-encoded report
parameter `Name` (missing -> empty string). The response body must be JSON: an array, or an object with exactly one
array-valued property (so `{"data": [...]}` works too). Pass a callable `fn(string $url, array $params): array`
as a connection instead for auth headers, another method, pagination, or `ext-curl`/Guzzle.

Ready-made GraphQL source (stdlib only, via `file_get_contents`/streams — no ext-curl required):

```php
use ReportDesigner\{ReportEngine, GraphqlProvider};

$engine = new ReportEngine(new GraphqlProvider(['main' => 'https://api.example.com/graphql']));
```
`query` is the GraphQL query text itself (not a URL); report parameters are sent as GraphQL `variables`, matched by
name. The response must be `{"data": {...}}` with no (or an empty) top-level `errors` array; `data` must have
exactly one field (the query's result), which must be an array, or an object with exactly one array-valued property
(one level deep, for Relay-style `{"people": {"nodes": [...]}}` wrappers). Pass a callable
`fn(array $body): array` as a connection instead for auth headers, a mock in tests, or `ext-curl`/Guzzle.

## Fonts

```php
$engine->addFont(file_get_contents(__DIR__ . '/fonts/NotoSansBengali-Regular.ttf'));
$engine->addFont(file_get_contents(__DIR__ . '/fonts/NotoSans-Regular.ttf'));
```

## Laravel

```php
// app/Providers/AppServiceProvider.php
public function register(): void
{
    $this->app->singleton(ReportEngine::class, function () {
        $engine = new ReportEngine(new SqlProvider(['main' => fn() => DB::connection()->getPdo()]));
        $engine->addFont(file_get_contents(resource_path('fonts/NotoSansBengali-Regular.ttf')));
        return $engine;
    });
}

// app/Http/Controllers/InvoiceController.php
class InvoiceController extends Controller
{
    public function pdf(Request $request, ReportEngine $engine)
    {
        $region = (string) $request->query('region', '');
        $pdf = $engine->renderPdf([
            'report'     => json_decode(file_get_contents(resource_path('reports/invoice.report.json')), true),
            'parameters' => ['Region' => $region],
            'data'       => ['invoices' => Invoice::where('region', $region)->get()->toArray()],   // Eloquent -> rows
        ]);
        return response($pdf, 200, ['Content-Type' => 'application/pdf', 'Content-Disposition' => 'inline; filename="invoice.pdf"']);
    }
}
// routes/web.php:  Route::get('/invoice.pdf', [InvoiceController::class, 'pdf']);
```
Queues: dispatch a job that renders and stores with `Storage::put("invoices/$id.pdf", $pdf)`. Octane (Swoole/RoadRunner):
the singleton is created per worker, which is what you want.

## Symfony

```yaml
# config/services.yaml
services:
  ReportDesigner\ReportEngine: ~      # shared service; add a data-source callable as the first argument if you use sql sources
```
```php
#[Route('/invoice.pdf')]
public function invoice(ReportEngine $engine, InvoiceRepository $repo, Request $request): Response
{
    $region = (string) $request->query->get('region', '');
    $pdf = $engine->renderPdf([
        'report'     => json_decode(file_get_contents($this->getParameter('kernel.project_dir').'/reports/invoice.report.json'), true),
        'parameters' => ['Region' => $region],
        'data'       => ['invoices' => $repo->findRowsByRegion($region)],       // Doctrine: ->getQuery()->getArrayResult()
    ]);
    return new Response($pdf, 200, ['Content-Type' => 'application/pdf', 'Content-Disposition' => 'inline; filename="invoice.pdf"']);
}
```

## CodeIgniter 4

```php
// app/Config/Services.php
public static function reports(bool $getShared = true): \ReportDesigner\ReportEngine
{
    if ($getShared) return static::getSharedInstance('reports');
    return new \ReportDesigner\ReportEngine();
}

// app/Controllers/Invoice.php
public function pdf()
{
    $db   = \Config\Database::connect();
    $rows = $db->table('invoices')->where('region', $this->request->getGet('region'))->get()->getResultArray();
    $pdf  = service('reports')->renderPdf([
        'report' => json_decode(file_get_contents(APPPATH . 'Reports/invoice.report.json'), true),
        'data'   => ['invoices' => $rows],
    ]);
    return $this->response->setContentType('application/pdf')->setBody($pdf);
}
```
**CodeIgniter 3**: `composer require` and enable `$config['composer_autoload'] = TRUE;`, then
`$this->output->set_content_type('application/pdf')->set_output($pdf);` with `$this->db->get('invoices')->result_array()` as rows.

## WordPress

Use it from a plugin; render on `admin-post.php` or a REST route and stream the bytes. The host must allow FFI (see above).

```php
add_action('admin_post_my_invoice', function () {
    if (!current_user_can('manage_options')) wp_die('Forbidden', 403);
    global $wpdb;
    $rows = $wpdb->get_results("SELECT * FROM {$wpdb->prefix}invoices", ARRAY_A);
    $pdf  = (new \ReportDesigner\ReportEngine())->renderPdf([
        'report' => json_decode(file_get_contents(plugin_dir_path(__FILE__) . 'invoice.report.json'), true),
        'data'   => ['invoices' => $rows],
    ]);
    header('Content-Type: application/pdf');
    header('Content-Disposition: inline; filename="invoice.pdf"');
    echo $pdf;
    exit;
});
```
Require Composer's autoloader from the plugin (`require __DIR__ . '/vendor/autoload.php';`) and ship `vendor/` with it.
On hosts without FFI, run the engine as a separate service and call it with `wp_remote_post`.

## Troubleshooting

- `Class "FFI" not found` / `FFI API is restricted`: install `ext-ffi` and set `ffi.enable=1` for your SAPI.
- Alpine images: the engine needs glibc. Use `php:8.x-fpm` (Debian).
- Several FPM workers each load the library once; memory is small (a few MB).
