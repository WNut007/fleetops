<?php

use Fleetbase\FleetOps\Reporting\Export\CsvExporter;
use Fleetbase\FleetOps\Reporting\Export\ExportDocument;
use Fleetbase\FleetOps\Reporting\Export\PdfExporter;
use Fleetbase\FleetOps\Reporting\Export\XlsxExporter;
use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\FleetOps\Reporting\Templates\DailyShipmentSummary;
use Fleetbase\Tests\Support\ReportDatabase;
use PhpOffice\PhpSpreadsheet\IOFactory;
use PhpOffice\PhpSpreadsheet\Shared\Date as ExcelDate;

/**
 * 250 trips over three days (100 + 100 + 50), each 1.5 km, 100 kg, 2 stops, for one customer.
 */
function reportExportDocument(?ReportRequest $request = null): ExportDocument
{
    $db       = new ReportDatabase();
    $customer = $db->customer('ห้างฯ ตัวอย่าง A');
    $vehicle  = $db->vehicle('70-1234 กทม.');
    foreach (['2026-12-01 03:00:00' => 100, '2026-12-02 03:00:00' => 100, '2026-12-03 03:00:00' => 50] as $created => $count) {
        for ($i = 0; $i < $count; $i++) {
            $db->order(['customer' => $customer, 'vehicle' => $vehicle, 'status' => 'completed', 'distance' => 1500, 'weights' => [100], 'stops' => 2, 'created_at' => $created]);
        }
    }

    $runner   = new ReportRunner($db->connection);
    $context  = $db->context('2026-12-01', '2026-12-09');
    $template = new DailyShipmentSummary();

    return ExportDocument::fromExport($template->title('th'), $context, $runner->export($template, $context, $request ?? new ReportRequest()), $runner);
}

function reportExportPath(string $extension): string
{
    return tempnam(sys_get_temp_dir(), 'rpt-test') . '.' . $extension;
}

test('the xlsx opens, has the sheet header, Thai labels, every row, group subtotals and the totals row', function () {
    $path = reportExportPath('xlsx');
    (new XlsxExporter())->write(reportExportDocument(), $path);

    $sheet = IOFactory::createReader('Xlsx')->load($path)->getActiveSheet();
    $cell  = fn (string $ref) => ($v = $sheet->getCell($ref)->getValue()) instanceof PhpOffice\PhpSpreadsheet\RichText\RichText ? $v->getPlainText() : $v;

    // Sheet header: report, company, date range, exported at.
    expect($cell('A1'))->toBe('สรุปการจัดส่งประจำวัน')
        ->and($cell('A2'))->toBe('บริษัท: บริษัท ทดสอบ')
        ->and($cell('A3'))->toBe('ช่วงวันที่: 1 ธ.ค. 2026 – 9 ธ.ค. 2026')
        ->and($cell('A4'))->toBe('ส่งออกเมื่อ: 9 ธ.ค. 2026 12:00')
        ->and($sheet->getTitle())->toBe('สรุปการจัดส่งประจำวัน');

    // Thai column headers, frozen under the header row.
    $headers = [];
    foreach (range('A', 'J') as $letter) {
        $headers[] = $cell($letter . '6');
    }
    expect($headers)->toBe(['วันที่', 'เลขติดตามพัสดุ', 'ลูกค้า', 'ทะเบียนรถ', 'ขนาดรถ', 'คนขับ', 'จุดส่ง', 'น้ำหนัก (กก.)', 'ระยะทาง (กม.)', 'สถานะ'])
        ->and($sheet->getFreezePane())->toBe('A7');

    // Group header, then rows: a real date, numbers as numbers (km not metres), Thai status text.
    expect($cell('A7'))->toBe('1 ธ.ค. 2026 · 100 แถว')
        ->and(ExcelDate::excelToDateTimeObject($cell('A8'))->format('Y-m-d'))->toBe('2026-12-01')
        ->and($sheet->getStyle('A8')->getNumberFormat()->getFormatCode())->toBe('[$-41E]d mmm yyyy')
        ->and($cell('C8'))->toBe('ห้างฯ ตัวอย่าง A')
        ->and($cell('E8'))->toBe('รถบรรทุก')
        ->and($cell('G8'))->toEqual(2)
        ->and($cell('H8'))->toEqual(100)
        ->and($cell('I8'))->toEqual(1.5)
        ->and($sheet->getStyle('I8')->getNumberFormat()->getFormatCode())->toBe('#,##0.0')
        ->and($cell('J8'))->toBe('เสร็จสิ้น');

    // 6 header lines + per day (group + rows + subtotal) + totals.
    $last = 6 + (1 + 100 + 1) + (1 + 100 + 1) + (1 + 50 + 1) + 1;
    expect($sheet->getHighestRow())->toBe($last)
        ->and($cell('A108'))->toBe('รวม 1 ธ.ค. 2026')
        ->and($cell('I108'))->toEqual(150)
        ->and($cell('A' . $last))->toBe('รวม (250 แถว)')
        ->and($cell('G' . $last))->toEqual(500)
        ->and($cell('H' . $last))->toEqual(25000)
        ->and($cell('I' . $last))->toEqual(375);

    // Rows counted: every trip is there once.
    $trips = 0;
    for ($row = 7; $row <= $last; $row++) {
        $trips += str_starts_with((string) $cell('B' . $row), 'DSV') ? 1 : 0;
    }
    expect($trips)->toBe(250)
        ->and($sheet->getColumnDimension('C')->getWidth())->toBeGreaterThan(12);

    @unlink($path);
});

test('the xlsx is written as a stream: memory stays flat as rows grow', function () {
    $path = reportExportPath('xlsx');
    memory_reset_peak_usage();
    $before = memory_get_usage();
    (new XlsxExporter())->write(reportExportDocument(new ReportRequest(grouping: 'none')), $path);

    expect(memory_get_peak_usage() - $before)->toBeLessThan(16 * 1024 * 1024)
        ->and(filesize($path))->toBeGreaterThan(1000);
    @unlink($path);
});

test('the csv is UTF-8 with a BOM, Thai headers, plain numbers, every row and the totals row', function () {
    $path = reportExportPath('csv');
    (new CsvExporter())->write(reportExportDocument(), $path);
    $content = file_get_contents($path);

    expect(substr($content, 0, 3))->toBe("\xEF\xBB\xBF");

    $rows = array_map('str_getcsv', explode("\n", trim(substr($content, 3))));
    expect($rows[0])->toBe(['วันที่', 'เลขติดตามพัสดุ', 'ลูกค้า', 'ทะเบียนรถ', 'ขนาดรถ', 'คนขับ', 'จุดส่ง', 'น้ำหนัก (กก.)', 'ระยะทาง (กม.)', 'สถานะ'])
        ->and($rows)->toHaveCount(1 + 250 + 1)
        ->and($rows[1])->toBe(['1 ธ.ค. 2026', 'DSV0000000001TH', 'ห้างฯ ตัวอย่าง A', '70-1234 กทม.', 'รถบรรทุก', '—', '2', '100', '1.5', 'เสร็จสิ้น'])
        ->and(end($rows))->toBe(['รวม', '', '', '', '', '', '500', '25000', '375', '']);
    @unlink($path);
});

test('the pdf embeds a Thai font and has the header and page numbers', function () {
    $document = reportExportDocument();
    $html     = (new PdfExporter())->html($document);

    expect(PdfExporter::font())->not->toBeNull()
        ->and(basename(PdfExporter::font()[0]))->toBe('Anuphan-Regular.ttf')
        ->and($html)->toContain('<h1>สรุปการจัดส่งประจำวัน</h1>')
        ->and($html)->toContain('ช่วงวันที่: <b>1 ธ.ค. 2026 – 9 ธ.ค. 2026</b>')
        ->and(substr_count($html, 'DSV00'))->toBe(250)
        ->and($html)->toContain('<tr class="total">');

    $path = reportExportPath('pdf');
    (new PdfExporter())->write(reportExportDocument(), $path);
    $pdf = file_get_contents($path);

    expect(substr($pdf, 0, 5))->toBe('%PDF-')
        ->and($pdf)->toMatch('/FontFile2/')                       // TrueType font embedded
        ->and($pdf)->toMatch('/\/MediaBox \[0(\.0+)? 0(\.0+)? 841\.89/') // A4 landscape
        ->and(preg_match_all('/\/Type\s*\/Page\b/', $pdf))->toBeGreaterThan(1);
    @unlink($path);
});

test('the page label of the pdf fills in both numbers', function () {
    expect(Fleetbase\FleetOps\Reporting\ReportText::get('export.page', ['page' => '{PAGE_NUM}', 'pages' => '{PAGE_COUNT}'], 'th'))->toBe('หน้า {PAGE_NUM} / {PAGE_COUNT}');
});

test('a long pdf is laid out in blocks that keep every row, the group headings and the same columns', function () {
    $exporter = new class extends PdfExporter {
        public function split(array $lines): array
        {
            return $this->blocks($lines);
        }
    };
    $row   = ['type' => 'row', 'cells' => ['x']];
    $group = ['type' => 'group', 'cells' => ['g']];

    // Cut at the first group boundary after BLOCK_ROWS...
    $lines  = array_merge([$group], array_fill(0, 160, $row), [$group], array_fill(0, 20, $row));
    $blocks = $exporter->split($lines);
    expect(array_map('count', $blocks))->toBe([161, 21])
        ->and($blocks[1][0]['type'])->toBe('group')
        ->and(array_merge(...$blocks))->toBe($lines);

    // ...and at BLOCK_MAX when there is none; a total row never starts a block alone.
    $lines  = array_merge(array_fill(0, 600, $row), [['type' => 'total', 'cells' => ['t']]]);
    $blocks = $exporter->split($lines);
    expect(array_map('count', $blocks))->toBe([300, 301])
        ->and($exporter->split([]))->toBe([[]]);
});

test('the pdf refuses more rows than it can lay out, with a Thai message', function () {
    try {
        (new PdfExporter())->assertFits(PdfExporter::MAX_ROWS + 1, 'th');
        $this->fail('expected the cap');
    } catch (ReportException $e) {
        expect($e->errorCode)->toBe('pdf_row_cap')
            ->and($e->getMessage())->toBe('PDF ส่งออกได้ไม่เกิน 5,000 แถว (รายงานนี้มี 5,001 แถว) กรุณาส่งออกเป็น Excel หรือลดช่วงวันที่');
    }
    (new PdfExporter())->assertFits(PdfExporter::MAX_ROWS, 'th');
});
