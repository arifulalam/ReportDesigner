<?php
// Dependency-free test runner:  php -d ffi.enable=1 tests/run.php
declare(strict_types=1);
require __DIR__ . '/../src/ReportException.php';
require __DIR__ . '/../src/ReportEngine.php';
require __DIR__ . '/../src/SqlProvider.php';
require __DIR__ . '/../src/RestProvider.php';
require __DIR__ . '/../src/GraphqlProvider.php';

use ReportDesigner\ReportEngine;
use ReportDesigner\ReportException;
use ReportDesigner\SqlProvider;
use ReportDesigner\RestProvider;
use ReportDesigner\GraphqlProvider;

$fx = __DIR__ . '/../../fixtures/';
$invoice = file_get_contents($fx . 'invoice-request.json');
$sql = file_get_contents($fx . 'sql-request.json');
$rest = file_get_contents($fx . 'rest-request.json');
$gql = file_get_contents($fx . 'graphql-request.json');
$failed = 0;
function t(string $name, callable $f): void { global $failed; try { $f(); echo "ok   $name\n"; } catch (\Throwable $e) { $failed++; echo "FAIL $name: " . $e->getMessage() . "\n"; } }
function eq($a, $b, string $m = ''): void { if ($a !== $b) throw new \Exception("not equal $m"); }
function ok(bool $c, string $m = ''): void { if (!$c) throw new \Exception("assertion failed $m"); }
function throws(callable $f, string $needle): void { try { $f(); } catch (ReportException $e) { ok(str_contains($e->getMessage(), $needle), "message was: " . $e->getMessage()); return; } throw new \Exception('no exception'); }

t('invoice html matches golden', function () use ($invoice, $fx) { $e = new ReportEngine(); eq($e->renderHtml($invoice), file_get_contents($fx . 'invoice.golden.html')); });
t('invoice pdf matches golden', function () use ($invoice, $fx) { $e = new ReportEngine(); eq($e->renderPdf($invoice), file_get_contents($fx . 'invoice.golden.pdf')); });
t('excel and word export', function () use ($invoice) {
    $e = new ReportEngine();
    $x = $e->renderXlsx($invoice); $d = $e->renderDocx($invoice);
    ok(substr($x, 0, 2) === 'PK' && strpos($x, 'xl/worksheets/sheet1.xml') !== false);
    ok(substr($d, 0, 2) === 'PK' && strpos($d, 'word/document.xml') !== false);
});
t('array request equals string request', function () use ($invoice) {
    $e = new ReportEngine();
    $arr = json_decode($invoice, true); // note: assoc decode turns {} into []; fixtures have none that matter
    eq($e->renderHtml($arr) === $e->renderHtml($invoice), true);
});
t('sql callback gets definition and defaulted parameters', function () use ($sql) {
    $seen = [];
    $e = new ReportEngine(function (array $ds, array $p) use (&$seen) { $seen[] = [$ds, $p]; return [['Name' => 'Ada'], ['Name' => 'Grace']]; });
    $html = $e->renderHtml($sql);
    ok(str_contains($html, 'Ada') && str_contains($html, 'Grace'));
    eq(count($seen), 1); eq($seen[0][0]['connection'], 'main'); eq($seen[0][1]['Region'], 'EU');
});
t('callback error message propagates', function () use ($sql) {
    $e = new ReportEngine(function () { throw new \RuntimeException('database offline'); });
    throws(fn() => $e->renderHtml($sql), 'database offline');
});
t('clear errors', function () use ($sql) {
    $e = new ReportEngine();
    throws(fn() => $e->renderHtml($sql), 'host provider');
    throws(fn() => $e->renderHtml('{}'), 'bad request');
    $e->close();
    throws(fn() => $e->renderHtml($sql), 'closed');
});
t('features and version', function () use ($invoice) {
    $f = ReportEngine::featuresUsed(json_decode($invoice)->report);
    ok(count($f['used']) > 3);
    ok(preg_match('/^\d+\.\d+\.\d+/', ReportEngine::nativeVersion()) === 1);
});
t('many renders', function () use ($invoice) { $e = new ReportEngine(); for ($i = 0; $i < 100; $i++) { $e->renderHtml($invoice); } });
function memdb(): \PDO {
    $db = new \PDO('sqlite::memory:');
    $db->exec("create table t(Name text, r text); insert into t values ('Ada','EU'),('Grace','US'),('Linus','EU')");
    return $db;
}
t('bindNamed skips strings, identifiers, comments and @@vars', function () {
    [$text, $names] = SqlProvider::bindNamed("select '@no', \"@no\", [@no], @@ROWCOUNT, @A, @b_2 -- @c\n from t /* @d */ where x=@A");
    eq($names, ['A', 'b_2', 'A']);
    eq($text, "select '@no', \"@no\", [@no], @@ROWCOUNT, ?, ? -- @c\n from t /* @d */ where x=?");
});
t('SqlProvider renders SQLite with bound parameters', function () use ($sql) {
    $e = new ReportEngine(new SqlProvider(['main' => memdb()]));
    $h = $e->renderHtml($sql);
    ok(str_contains($h, 'Ada') && str_contains($h, 'Linus') && !str_contains($h, 'Grace'));
    $r = json_decode($sql, true); $r['parameters'] = ['Region' => 'US'];
    ok(str_contains($e->renderHtml($r), 'Grace'));
});
t('SqlProvider factory and errors', function () use ($sql) {
    $p = new SqlProvider(['a' => fn() => memdb()]);
    eq($p(['name' => 'q', 'type' => 'sql', 'query' => 'select Name from t where r=@R'], ['R' => 'US']), [['Name' => 'Grace']]);
    try { $p(['name' => 'q', 'type' => 'sql', 'connection' => 'zzz', 'query' => 'select 1'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), '"zzz" is not registered')); }
    try { $p(['name' => 'q', 'type' => 'rest'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), 'only "sql"')); }
    $bad = json_decode($sql, true); $bad['report']['dataSources'][0]['query'] = 'select nope from nowhere';
    throws(fn() => (new ReportEngine(new SqlProvider(['main' => fn() => memdb()])))->renderHtml($bad), 'nowhere');
});
// a PHP built-in server, as a child process, responding from a tiny router script keyed by query string
function withServer(string $router, callable $f): void
{
    $dir = sys_get_temp_dir() . '/rd-php-rest-' . bin2hex(random_bytes(4));
    mkdir($dir);
    file_put_contents($dir . '/router.php', $router);
    $port = random_int(20000, 60000);
    $cmd = sprintf('php -S 127.0.0.1:%d %s > /dev/null 2>&1 & echo $!', $port, escapeshellarg($dir . '/router.php'));
    $pid = (int)trim(shell_exec($cmd));
    $url = "http://127.0.0.1:$port/";
    // wait for the server to accept connections
    for ($i = 0; $i < 50; $i++) {
        $ctx = stream_context_create(['http' => ['ignore_errors' => true, 'timeout' => 1]]);
        if (@file_get_contents($url, false, $ctx) !== false) { break; }
        usleep(50000);
    }
    try { $f($url); } finally { posix_kill($pid, SIGTERM); @unlink($dir . '/router.php'); @rmdir($dir); }
}

t('RestProvider binds report parameters into the URL', function () use ($rest) {
    $router = '<?php $q = $_SERVER["QUERY_STRING"] ?? ""; header("Content-Type: application/json");'
        . ' if (str_contains($q, "region=EU")) { echo \'[{"Name":"Ada"},{"Name":"Linus"}]\'; }'
        . ' elseif (str_contains($q, "region=US")) { echo \'[{"Name":"Grace"}]\'; } else { echo "[]"; }';
    withServer($router, function (string $url) use ($rest) {
        $e = new ReportEngine(new RestProvider(['main' => $url]));
        $h = $e->renderHtml($rest);
        ok(str_contains($h, 'Ada') && str_contains($h, 'Linus') && !str_contains($h, 'Grace'));
        $r = json_decode($rest, true); $r['parameters'] = ['Region' => 'US'];
        ok(str_contains($e->renderHtml($r), 'Grace'));
    });
});
t('RestProvider unwraps a single array property and reports HTTP errors', function () use ($rest) {
    $router = '<?php header("Content-Type: application/json"); echo \'{"data":[{"Name":"Ada"}]}\';';
    withServer($router, function (string $url) use ($rest) {
        $e = new ReportEngine(new RestProvider(['main' => $url]));
        ok(str_contains($e->renderHtml($rest), 'Ada'));
    });
    $router500 = '<?php http_response_code(500); echo "oops";';
    withServer($router500, function (string $url) use ($rest) {
        $p = new RestProvider(['main' => $url]);
        try { $p(['name' => 'q', 'type' => 'rest', 'query' => 'x'], []); throw new \Exception('no exception'); }
        catch (\RuntimeException $x) { ok(str_contains($x->getMessage(), 'HTTP 500')); }
    });
});
t('RestProvider errors and custom connection', function () {
    $p = new RestProvider(['a' => 'http://127.0.0.1:1']);
    try { $p(['name' => 'q', 'type' => 'rest', 'connection' => 'zzz', 'query' => 'x'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), '"zzz" is not registered')); }
    try { $p(['name' => 'q', 'type' => 'sql'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), 'only "rest"')); }
    $c = new RestProvider(['x' => fn(string $url, array $params) => [['url' => $url, 'region' => $params['Region'] ?? null]]]);
    eq($c(['name' => 'q', 'type' => 'rest', 'query' => 'people?r=@Region'], ['Region' => 'EU']), [['url' => 'people?r=EU', 'region' => 'EU']]);
});
t('RestProvider::substitute skips quoted strings', function () {
    eq(RestProvider::substitute("a/@Name/'@no'/b", ['Name' => 'A B']), 'a/A%20B/\'@no\'/b');
});

t('GraphqlProvider sends variables and returns the single list field', function () use ($gql) {
    $router = '<?php $b = json_decode(file_get_contents("php://input"), true); $r = $b["variables"]["Region"] ?? null;'
        . ' header("Content-Type: application/json");'
        . ' if ($r === "EU") { echo \'{"data":{"people":[{"Name":"Ada"},{"Name":"Linus"}]}}\'; }'
        . ' elseif ($r === "US") { echo \'{"data":{"people":[{"Name":"Grace"}]}}\'; } else { echo \'{"data":{"people":[]}}\'; }';
    withServer($router, function (string $url) use ($gql) {
        $e = new ReportEngine(new GraphqlProvider(['main' => $url]));
        $h = $e->renderHtml($gql);
        ok(str_contains($h, 'Ada') && str_contains($h, 'Linus') && !str_contains($h, 'Grace'));
        $r = json_decode($gql, true); $r['parameters'] = ['Region' => 'US'];
        ok(str_contains($e->renderHtml($r), 'Grace'));
    });
});
t('GraphqlProvider unwraps a Relay-style nodes wrapper and surfaces GraphQL/HTTP errors', function () use ($gql) {
    $router = '<?php header("Content-Type: application/json"); echo \'{"data":{"people":{"nodes":[{"Name":"Ada"}]}}}\';';
    withServer($router, function (string $url) use ($gql) {
        $e = new ReportEngine(new GraphqlProvider(['main' => $url]));
        ok(str_contains($e->renderHtml($gql), 'Ada'));
    });
    $routerErr = '<?php header("Content-Type: application/json"); echo \'{"errors":[{"message":"bad field"}]}\';';
    withServer($routerErr, function (string $url) use ($gql) {
        $e = new ReportEngine(new GraphqlProvider(['main' => $url]));
        throws(fn() => $e->renderHtml($gql), 'bad field');
    });
    $router500 = '<?php http_response_code(500); echo "oops";';
    withServer($router500, function (string $url) {
        $p = new GraphqlProvider(['main' => $url]);
        try { $p(['name' => 'q', 'type' => 'graphql', 'query' => 'x'], []); throw new \Exception('no exception'); }
        catch (\RuntimeException $x) { ok(str_contains($x->getMessage(), 'HTTP 500')); }
    });
});
t('GraphqlProvider errors and custom connection', function () {
    $p = new GraphqlProvider(['a' => 'http://127.0.0.1:1']);
    try { $p(['name' => 'q', 'type' => 'graphql', 'connection' => 'zzz', 'query' => 'x'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), '"zzz" is not registered')); }
    try { $p(['name' => 'q', 'type' => 'rest'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), 'only "graphql"')); }
    try { $p(['name' => 'q', 'type' => 'graphql'], []); throw new \Exception('no exception'); }
    catch (\InvalidArgumentException $x) { ok(str_contains($x->getMessage(), 'has no query')); }
    $c = new GraphqlProvider(['x' => fn(array $body) => ['data' => ['people' => [['q' => $body['query'], 'r' => $body['variables']['Region'] ?? null]]]]]);
    eq($c(['name' => 'q', 'type' => 'graphql', 'query' => 'query($Region: String) { people(region: $Region) { Name } }'], ['Region' => 'EU']),
        [['q' => 'query($Region: String) { people(region: $Region) { Name } }', 'r' => 'EU']]);
});
t('GraphqlProvider requires data to have exactly one field', function () {
    $router = '<?php header("Content-Type: application/json"); echo \'{"data":{"a":1,"b":2}}\';';
    withServer($router, function (string $url) {
        $p = new GraphqlProvider(['main' => $url]);
        try { $p(['name' => 'q', 'type' => 'graphql', 'query' => 'x'], []); throw new \Exception('no exception'); }
        catch (\UnexpectedValueException $x) { ok(str_contains($x->getMessage(), 'exactly one field') && str_contains($x->getMessage(), 'has 2')); }
    });
});
exit($failed ? 1 : 0);
