<?php
declare(strict_types=1);

namespace ReportDesigner;

/** The engine rejected the request (bad report, missing data, licence, data source failure). */
class ReportException extends \RuntimeException
{
}
