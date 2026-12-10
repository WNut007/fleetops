<?php

namespace Fleetbase\FleetOps\Reporting\Export;

/**
 * Writes an ExportDocument to a file.
 */
interface Exporter
{
    /** File extension without the dot. */
    public function extension(): string;

    public function mimeType(): string;

    /** Write the whole document to $path. */
    public function write(ExportDocument $document, string $path): void;
}
