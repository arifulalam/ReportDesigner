<?php
// composer install && php -d ffi.enable=1 render.php          (optional: php -d ffi.enable=1 render.php South 1000)
// If PHP says FFI is disabled, set ffi.enable=1 in php.ini (or pass -d ffi.enable=1 as above) and enable extension=ffi.
require __DIR__ . '/vendor/autoload.php';

use ReportDesigner\ReportEngine;

$shared = dirname(__DIR__) . '/shared';
$request = [
    'report'     => json_decode(file_get_contents("$shared/sales.report.json"), true),
    'parameters' => ['Region' => $argv[1] ?? '', 'MinAmount' => (float) ($argv[2] ?? 500)],
    'data'       => ['sales' => json_decode(file_get_contents("$shared/sales.data.json"), true)],
    'now'        => '2026-11-30T09:00:00Z',   // fixed so the output is reproducible; leave out to use the current time
];

// a thermal/label printer has nothing to do with the sales register above; it's a second, self-contained report
// (examples/shared/receipt.report.json, the same one templates/receipt.report.json ships as a starting point)
$receiptRequest = [
    'report' => json_decode(file_get_contents("$shared/receipt.report.json"), true),
    'now'    => '2026-11-30T09:00:00Z',
];

$engine = new ReportEngine();
@mkdir(__DIR__ . '/out');
$files = [
    'sales.pdf'  => $engine->renderPdf($request),
    'sales.html' => $engine->renderHtml($request),
    'sales.xlsx' => $engine->renderXlsx($request),
    'sales.docx' => $engine->renderDocx($request),
    'sales.csv'  => $engine->renderCsv($request),
];
foreach ($files as $name => $bytes) {
    file_put_contents(__DIR__ . "/out/$name", $bytes);
    echo "wrote out/$name (" . strlen($bytes) . " bytes)\n";
}

// receipt printer formats: a thermal receipt (ESC/POS) and two label-printer dialects (Zebra ZPL, Eltron EPL)
$receiptFiles = [
    'receipt.escpos' => $engine->renderEscpos($receiptRequest),
    'receipt.zpl'    => $engine->renderZpl($receiptRequest),
    'receipt.epl'    => $engine->renderEpl($receiptRequest),
];
foreach ($receiptFiles as $name => $bytes) {
    file_put_contents(__DIR__ . "/out/$name", $bytes);
    echo "wrote out/$name (" . strlen($bytes) . " bytes)\n";
}
