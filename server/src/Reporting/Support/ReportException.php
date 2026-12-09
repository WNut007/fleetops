<?php

namespace Fleetbase\FleetOps\Reporting\Support;

/**
 * A report request the user can fix (missing date range, range too long, row cap hit...). The message is
 * already in the user's language; the code lets the console react to a specific case.
 */
class ReportException extends \RuntimeException
{
    public function __construct(string $message, public readonly string $errorCode = 'report_error', public readonly int $status = 422)
    {
        parent::__construct($message);
    }

    public function toArray(): array
    {
        return ['error' => $this->getMessage(), 'code' => $this->errorCode];
    }
}
