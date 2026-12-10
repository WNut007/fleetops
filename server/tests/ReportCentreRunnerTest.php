<?php

use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\Support\DateRange;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\FleetOps\Reporting\Templates\DailyShipmentSummary;
use Fleetbase\Tests\Support\ReportDatabase;

function reportDateRangeError(callable $callback): ?string
{
    try {
        $callback();
    } catch (ReportException $e) {
        return $e->errorCode;
    }

    return null;
}

test('every run needs a date range of at most the company maximum', function () {
    expect(reportDateRangeError(fn () => DateRange::fromInput(null, '2026-12-09', 'Asia/Bangkok', 3)))->toBe('date_range_required')
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2026-12-09', '', 'Asia/Bangkok', 3)))->toBe('date_range_required')
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2026-12-10', '2026-12-09', 'Asia/Bangkok', 3)))->toBe('date_range_invalid')
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2026-02-30', '2026-12-09', 'Asia/Bangkok', 3)))->toBe('date_range_invalid')
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2024-01-01', '2026-12-31', 'Asia/Bangkok', 3)))->toBeNull()
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2024-01-01', '2027-01-01', 'Asia/Bangkok', 3)))->toBe('date_range_too_long')
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2026-01-01', '2026-12-31', 'Asia/Bangkok', 1)))->toBeNull()
        ->and(reportDateRangeError(fn () => DateRange::fromInput('2025-12-31', '2026-12-31', 'Asia/Bangkok', 1)))->toBe('date_range_too_long');
});

test('the date range messages are Thai', function () {
    try {
        DateRange::fromInput('2020-01-01', '2026-12-09', 'Asia/Bangkok', 3);
    } catch (ReportException $e) {
        expect($e->getMessage())->toBe('ช่วงวันที่ยาวเกินไป เลือกได้ไม่เกิน 3 ปี');
    }
});

test('the range is whole local days in the company time zone turned into a UTC interval', function () {
    $range = DateRange::fromInput('2026-12-01', '2026-12-09', 'Asia/Bangkok', 3);

    expect($range->startUtc())->toBe('2026-11-30 17:00:00')
        ->and($range->endUtc())->toBe('2026-12-09 17:00:00')
        ->and($range->offsetMinutes())->toBe(420)
        ->and($range->days())->toBe(9);
});

test('a run returns every row of the company in the range, nothing outside it', function () {
    $db = new ReportDatabase();
    $db->order(['created_at' => '2026-11-30 16:59:59']);            // 30 Nov 23:59 Bangkok: before
    $first = $db->order(['created_at' => '2026-11-30 17:00:00']);   // 1 Dec 00:00 Bangkok: in
    $db->order(['created_at' => '2026-12-09 16:59:59']);            // 9 Dec 23:59 Bangkok: in
    $db->order(['created_at' => '2026-12-09 17:00:00']);            // 10 Dec 00:00 Bangkok: after
    $db->order(['created_at' => '2026-12-05 03:00:00', 'company' => ReportDatabase::OTHER]);
    $db->order(['created_at' => '2026-12-05 03:00:00', 'deleted_at' => '2026-12-06 00:00:00']);
    $db->order(['created_at' => '2026-11-20 03:00:00', 'scheduled_at' => '2026-12-03 02:00:00']); // scheduled in range

    $result = (new ReportRunner($db->connection))->run(new DailyShipmentSummary(), $db->context('2026-12-01', '2026-12-09'), new ReportRequest(grouping: 'none'));

    expect($result['meta']['total'])->toBe(3)
        ->and(array_column(array_column($result['rows'], 'values'), 'date'))->toContain('2026-12-01', '2026-12-09', '2026-12-03');
});

test('rows are paged on the server, 50 by default, 25 or 100 on request', function () {
    $db = new ReportDatabase();
    for ($i = 0; $i < 120; $i++) {
        $db->order(['created_at' => '2026-12-02 03:00:00']);
    }
    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');

    $page3 = $runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', page: 3));
    expect($page3['meta'])->toMatchArray(['total' => 120, 'page' => 3, 'per_page' => 50, 'last_page' => 3, 'from' => 101, 'to' => 120])
        ->and($page3['rows'])->toHaveCount(20);

    expect($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', perPage: 25))['rows'])->toHaveCount(25)
        ->and($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', perPage: 100))['rows'])->toHaveCount(100)
        ->and($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', perPage: 5000))['meta']['per_page'])->toBe(50);

    // A page past the end shows the last page.
    expect($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', page: 99))['meta']['page'])->toBe(3);

    // Pages do not overlap and together hold every row.
    $ids = [];
    foreach ([1, 2, 3] as $page) {
        $ids = array_merge($ids, array_column($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', page: $page))['rows'], 'id'));
    }
    expect(array_unique($ids))->toHaveCount(120);
});

test('columns sort on the server and unknown sort columns fall back to the default', function () {
    $db = new ReportDatabase();
    foreach ([30000, 10000, 20000] as $distance) {
        $db->order(['distance' => $distance]);
    }
    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');

    $desc = $runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', sort: 'distance', direction: 'desc'));
    expect(array_column(array_column($desc['rows'], 'values'), 'distance'))->toBe([30000, 20000, 10000])
        ->and($desc['sort'])->toBe(['column' => 'distance', 'direction' => 'desc']);

    $fallback = $runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'none', sort: 'o.id; drop table orders', direction: 'desc'));
    expect($fallback['sort']['column'])->toBe('tracking_number')
        ->and($fallback['meta']['total'])->toBe(3);
});

test('the totals row sums numeric columns over all rows, not only the page', function () {
    $db = new ReportDatabase();
    for ($i = 0; $i < 60; $i++) {
        $db->order(['distance' => 1500, 'weights' => [100], 'stops' => 2]);
    }

    $result = (new ReportRunner($db->connection))->run(new DailyShipmentSummary(), $db->context('2026-12-01', '2026-12-09'), new ReportRequest(grouping: 'none'));

    expect($result['rows'])->toHaveCount(50)
        ->and($result['totals']['count'])->toBe(60)
        ->and($result['totals']['values']['stops'])->toEqual(120)
        ->and($result['totals']['values']['weight'])->toEqual(6000)
        ->and($result['totals']['values']['distance'])->toEqual(90000)
        ->and($result['totals']['display']['distance'])->toBe('90.0')
        ->and($result['totals']['display']['weight'])->toBe('6,000')
        ->and($result['totals']['values'])->not->toHaveKey('status');
});

test('group by date gives a subtotal per day for the groups on the page', function () {
    $db = new ReportDatabase();
    $db->order(['created_at' => '2026-12-07 20:00:00', 'distance' => 48200, 'stops' => 5]); // 8 Dec Bangkok
    $db->order(['created_at' => '2026-12-08 02:00:00', 'distance' => 112600, 'stops' => 3]);
    $db->order(['created_at' => '2026-12-09 02:00:00', 'distance' => 61800, 'stops' => 4]);

    $result = (new ReportRunner($db->connection))->run(new DailyShipmentSummary(), $db->context('2026-12-01', '2026-12-09'), new ReportRequest());

    expect($result['grouping'])->toBe('date')
        ->and(array_column($result['rows'], 'group'))->toBe(['2026-12-08', '2026-12-08', '2026-12-09'])
        ->and($result['groups'])->toHaveCount(2)
        ->and($result['groups'][0])->toMatchArray(['value' => '2026-12-08', 'label' => '8 ธ.ค. 2026', 'count' => 2])
        ->and($result['groups'][0]['totals']['values']['stops'])->toEqual(8)
        ->and($result['groups'][0]['totals']['display']['distance'])->toBe('160.8')
        ->and($result['groups'][1]['totals']['values']['distance'])->toEqual(61800);
});

test('group by customer, vehicle or driver uses the column values as group labels', function () {
    $db  = new ReportDatabase();
    $a   = $db->customer('ห้างฯ ตัวอย่าง A');
    $b   = $db->customer('บริษัท ตัวอย่าง B');
    $db->order(['customer' => $a]);
    $db->order(['customer' => $b]);
    $db->order(['customer' => $a]);

    $result = (new ReportRunner($db->connection))->run(new DailyShipmentSummary(), $db->context('2026-12-01', '2026-12-09'), new ReportRequest(grouping: 'customer'));

    expect(array_column($result['groups'], 'label'))->toBe(['บริษัท ตัวอย่าง B', 'ห้างฯ ตัวอย่าง A'])
        ->and(array_column($result['groups'], 'count'))->toBe([1, 2]);
});

test('the hard cap stops exports with a Thai message but is only a safety net', function () {
    $db       = new ReportDatabase();
    $template = new class extends DailyShipmentSummary {
        public function maxRows(): int
        {
            return 2;
        }
    };
    for ($i = 0; $i < 3; $i++) {
        $db->order();
    }
    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');

    // The screen still pages through every row.
    expect($runner->run($template, $context, new ReportRequest(grouping: 'none'))['meta']['total'])->toBe(3);

    try {
        $runner->export($template, $context, new ReportRequest());
        $this->fail('expected the cap');
    } catch (ReportException $e) {
        expect($e->errorCode)->toBe('row_cap')
            ->and($e->getMessage())->toBe('รายงานนี้มี 3 แถว เกินขีดจำกัด 2 แถว กรุณาลดช่วงวันที่หรือเพิ่มตัวกรอง');
    }
});
