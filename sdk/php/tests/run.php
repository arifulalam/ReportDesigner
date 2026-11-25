<?php
// Dependency-free test runner:  php -d ffi.enable=1 tests/run.php
declare(strict_types=1);
require __DIR__ . '/../src/ReportException.php';
require __DIR__ . '/../src/ReportEngine.php';
require __DIR__ . '/../src/SqlProvider.php';

use ReportDesigner\ReportEngine;
use ReportDesigner\ReportException;
use ReportDesigner\SqlProvider;

$fx = __DIR__ . '/../../fixtures/';
$invoice = file_get_contents($fx . 'invoice-request.json');
$sql = file_get_contents($fx . 'sql-request.json');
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
exit($failed ? 1 : 0);
