<?php
// composer require reportdesigner/reportdesigner     (php.ini: ffi.enable=1 or preload; see docs/php.md)
// php -S localhost:8080 invoice.php      ->  http://localhost:8080/?region=EU
declare(strict_types=1);
require __DIR__ . '/vendor/autoload.php';

use ReportDesigner\ReportEngine;

$sample = json_decode(file_get_contents(getenv('REQUEST') ?: __DIR__ . '/../../../sdk/fixtures/invoice-request.json'), true);
$sample['parameters']['Region'] = (string)($_GET['region'] ?? '');

$engine = new ReportEngine();
// $engine->addFont(file_get_contents('NotoSansBengali-Regular.ttf'));   // only for non-Latin text
header('Content-Type: application/pdf');
echo $engine->renderPdf($sample);
