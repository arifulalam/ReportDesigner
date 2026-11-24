<?php
// Dependency-free test runner:  php -d ffi.enable=1 tests/run.php
declare(strict_types=1);
require __DIR__ . '/../src/ReportException.php';
require __DIR__ . '/../src/ReportEngine.php';

use ReportDesigner\ReportEngine;
use ReportDesigner\ReportException;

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
exit($failed ? 1 : 0);
