<?php

use Fleetbase\FleetOps\Notifications\ReportExportReady;
use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Export\ReportExportService;
use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportSettings;
use Fleetbase\FleetOps\Reporting\Saved\SavedReportQuery;
use Fleetbase\FleetOps\Reporting\Support\ReportException;

function reportCentreSource(string $path): string
{
    return file_get_contents(dirname(__DIR__) . '/src/' . $path);
}

/** method => permission(s) from the controller's authorizeMethods() map. */
function reportCentrePermissions(): array
{
    preg_match('/authorizeMethods\(\[(.*?)\]\);/s', reportCentreSource('Http/Controllers/Internal/v1/ReportCentreController.php'), $map);
    preg_match_all("/'(\\w+)'\\s*=>\\s*(\\[[^\\]]*\\]|'[^']*')/", $map[1], $entries, PREG_SET_ORDER);

    $permissions = [];
    foreach ($entries as [, $method, $value]) {
        preg_match_all("/'([^']+)'/", $value, $values);
        $permissions[$method] = $values[1];
    }

    return $permissions;
}

test('every report centre route is guarded by an IAM report permission', function () {
    preg_match_all("/'ReportCentreController@(\\w+)'/", reportCentreSource('routes.php'), $routes);
    $permissions = reportCentrePermissions();

    $unguarded = array_diff(array_unique($routes[1]), array_keys($permissions), ['downloadSigned']);
    expect($routes[1])->toHaveCount(15)
        ->and($unguarded)->toBe([]);

    foreach ($permissions as $method => $list) {
        foreach ($list as $permission) {
            expect($permission)->toMatch('/^(list|view|execute|export|create|update) report$/');
        }
    }
});

test('viewing runs a report, exporting needs the export permission, settings need update', function () {
    $permissions = reportCentrePermissions();

    expect($permissions['run'])->toBe(['view report', 'execute report'])
        ->and($permissions['runSaved'])->toBe(['view report', 'execute report'])
        ->and($permissions['export'])->toBe(['export report'])
        ->and($permissions['exportSaved'])->toBe(['export report'])
        ->and($permissions['copyToBuilder'])->toBe(['create report'])
        ->and($permissions['updateSettings'])->toBe(['update report']);
});

test('the bell download link is a signed route outside the login group, and exports are logged', function () {
    $routes = reportCentreSource('routes.php');
    expect($routes)->toMatch("/report-centre\\/exports\\/\\{id\\}\\/download', 'ReportCentreController@downloadSigned'\\)\\s*->middleware\\(\\['signed'/");

    $controller = reportCentreSource('Http/Controllers/Internal/v1/ReportCentreController.php');
    expect(substr_count($controller, '$this->logExport('))->toBe(2)
        ->and($controller)->toContain("activity('report_exported')");
});

test('export formats: xlsx and excel are the same real Excel file, csv and pdf, nothing else', function () {
    expect(ReportExportService::normalizeFormat('xlsx'))->toBe('xlsx')
        ->and(ReportExportService::normalizeFormat('Excel'))->toBe('xlsx')
        ->and(ReportExportService::normalizeFormat('csv'))->toBe('csv')
        ->and(ReportExportService::normalizeFormat('pdf'))->toBe('pdf')
        ->and(ReportExportService::exporter('excel')->extension())->toBe('xlsx');

    try {
        ReportExportService::normalizeFormat('docx', 'th');
        $this->fail('expected an error');
    } catch (ReportException $e) {
        expect($e->getMessage())->toBe('รูปแบบไฟล์ไม่รองรับ')->and($e->errorCode)->toBe('unknown_format');
    }
});

test('large exports run in the background', function () {
    expect(ReportExportService::shouldQueue(20000))->toBeFalse()
        ->and(ReportExportService::shouldQueue(20001))->toBeTrue()
        ->and(ReportExportService::shouldQueue(500, 'pdf'))->toBeFalse()
        ->and(ReportExportService::shouldQueue(501, 'pdf'))->toBeTrue();
});

test('the maximum date range is per company: 3 years by default, kept between 1 and 10', function () {
    expect(ReportSettings::normalize(null))->toBe(['max_range_years' => 3])
        ->and(ReportSettings::normalize([]))->toBe(['max_range_years' => 3])
        ->and(ReportSettings::normalize(['max_range_years' => '5']))->toBe(['max_range_years' => 5])
        ->and(ReportSettings::normalize(['max_range_years' => 0]))->toBe(['max_range_years' => 3])
        ->and(ReportSettings::normalize(['max_range_years' => 50]))->toBe(['max_range_years' => 10])
        ->and(ReportSettings::normalize(['max_range_years' => -2]))->toBe(['max_range_years' => 1]);
});

test('a saved builder limit, including the old default of 50, means no limit when the report is read', function () {
    $config = ['table' => ['name' => 'orders'], 'columns' => [['name' => 'public_id']], 'limit' => 50, 'offset' => 100];

    expect(SavedReportQuery::normalizeConfig($config))->toBe(['table' => ['name' => 'orders'], 'columns' => [['name' => 'public_id']]])
        ->and(SavedReportQuery::normalizeConfig(['table' => ['name' => 'orders'], 'limit' => 5000]))->not->toHaveKey('limit');
});

test('builder column types map to the report centre presentation', function () {
    expect(SavedReportQuery::columnType('string', 'status'))->toBe(Column::STATUS)
        ->and(SavedReportQuery::columnType('string', 'orders.status'))->toBe(Column::STATUS)
        ->and(SavedReportQuery::columnType('integer', 'count'))->toBe(Column::INTEGER)
        ->and(SavedReportQuery::columnType('sum', 'distance'))->toBe(Column::DECIMAL)
        ->and(SavedReportQuery::columnType('datetime', 'created_at'))->toBe(Column::DATETIME)
        ->and(SavedReportQuery::columnType('date', 'next_due_date'))->toBe(Column::DATE)
        ->and(SavedReportQuery::columnType('boolean', 'is_active'))->toBe(Column::BOOLEAN)
        ->and(SavedReportQuery::columnType('string', 'public_id'))->toBe(Column::TEXT);
});

test('a request keeps only clean filter values when stored in a preset or a queued export', function () {
    $request = ReportRequest::fromArray([
        'filters'   => ['status' => ['completed', '', ['nested']], 'customer' => 'c-1', 'bad key!' => ['x']],
        'group_by'  => 'customer',
        'sort'      => 'distance',
        'direction' => 'DESC',
        'page'      => 0,
        'per_page'  => 1000,
        'columns'   => 'date,plate',
    ]);

    expect($request->toArray())->toBe([
        'filters'   => ['status' => ['completed'], 'customer' => ['c-1']],
        'group_by'  => 'customer',
        'sort'      => 'distance',
        'direction' => 'desc',
        'page'      => 1,
        'per_page'  => 50,
        'columns'   => ['date', 'plate'],
    ])->and(ReportRequest::fromArray($request->toArray())->toArray())->toBe($request->toArray());
});

test('a saved filter preset holds the template, a name, the date preset and the cleaned request', function () {
    $preset = ReportSettings::normalizePreset([
        'template'     => 'daily-shipment',
        'name'         => '  ลูกค้า A เดือนนี้  ',
        'range'        => ['preset' => 'this_month', 'from' => '2026-12-01', 'to' => 'tomorrow'],
        'request'      => ['filters' => ['customer' => ['c-1']], 'group_by' => 'date'],
        'company_uuid' => 'someone-else',
    ]);

    expect($preset)->toBe([
        'template' => 'daily-shipment',
        'name'     => 'ลูกค้า A เดือนนี้',
        'range'    => ['preset' => 'this_month', 'from' => '2026-12-01', 'to' => null],
        'request'  => ['filters' => ['customer' => ['c-1']], 'group_by' => 'date', 'sort' => null, 'direction' => 'asc', 'page' => 1, 'per_page' => 50, 'columns' => null],
    ]);
    expect(ReportSettings::normalizePreset(['range' => ['preset' => 'forever']])['range']['preset'])->toBe('custom');
});

test('the bell notification has a Thai subject and message, and the download link only when ready', function () {
    $export = ['id' => 'e-1', 'title' => 'สรุปการจัดส่งประจำวัน', 'format' => 'xlsx', 'locale' => 'th', 'expires_label' => '16 ธ.ค. 2026 12:00', 'url' => 'https://example.test/dl'];

    $ready = (new ReportExportReady($export))->toArray(null);
    expect($ready)->toMatchArray([
        'subject'   => 'ไฟล์รายงานพร้อมดาวน์โหลด',
        'message'   => 'สรุปการจัดส่งประจำวัน (Excel) พร้อมแล้ว ลิงก์ดาวน์โหลดใช้ได้ถึง 16 ธ.ค. 2026 12:00',
        'url'       => 'https://example.test/dl',
        'export_id' => 'e-1',
        'status'    => 'ready',
    ])->and((new ReportExportReady($export))->via(null))->toBe(['database', 'broadcast']);

    $failed = (new ReportExportReady($export, true))->toArray(null);
    expect($failed['subject'])->toBe('ส่งออกรายงานไม่สำเร็จ')
        ->and($failed['url'])->toBeNull();
});

test('every report centre class loads (no signature clash with core classes it extends)', function () {
    $classes = [
        Fleetbase\FleetOps\Http\Controllers\Internal\v1\ReportCentreController::class,
        Fleetbase\FleetOps\Jobs\ExportReportJob::class,
        ReportExportReady::class,
        ReportExportService::class,
        Fleetbase\FleetOps\Reporting\Export\XlsxExporter::class,
        Fleetbase\FleetOps\Reporting\Export\CsvExporter::class,
        Fleetbase\FleetOps\Reporting\Export\PdfExporter::class,
        SavedReportQuery::class,
        Fleetbase\FleetOps\Reporting\ReportContextFactory::class,
        ReportSettings::class,
        Fleetbase\FleetOps\Reporting\ReportTemplateRegistry::class,
        Fleetbase\FleetOps\Reporting\Templates\BuilderConfigs::class,
    ];

    foreach ($classes as $class) {
        expect(class_exists($class))->toBeTrue();
    }
});

test('every standard report can be copied into the builder with an unlimited query', function () {
    foreach ((new Fleetbase\FleetOps\Reporting\ReportTemplateRegistry())->all() as $key => $template) {
        $config = $template->builderConfig();
        expect($config)->toBeArray()
            ->and($config['table']['name'])->toBeString()
            ->and($config['columns'])->not->toBeEmpty()
            ->and($config)->not->toHaveKey('limit')
            ->and(SavedReportQuery::DATE_COLUMNS)->toContain($config['date_column']);
    }
});

test('a download link is shown only once the file is ready, and files never go to the web-public disk', function () {
    $record = ['id' => 'e-1', 'status' => 'pending', 'title' => 'x', 'url' => 'https://example.test/dl', 'file' => 'report-exports/c/e-1.xlsx'];
    expect(ReportExportService::present($record))->not->toHaveKey('url')
        ->and(ReportExportService::present(['status' => 'ready'] + $record))->toHaveKey('url')
        ->and(ReportExportService::present(['status' => 'ready'] + $record))->not->toHaveKey('file');

    $service = file_get_contents(__DIR__ . '/../src/Reporting/Export/ReportExportService.php');
    $prune   = file_get_contents(__DIR__ . '/../src/Console/Commands/PruneReportExports.php');
    expect($service)->toContain("return \$disk === 'public' ? 'local' : \$disk;")
        ->and($prune)->toContain('Storage::disk(ReportExportService::disk())');
});

test('a queue worker that cannot see the export record fails loudly', function () {
    $service = new class extends ReportExportService {
        public function find(string $id): ?array
        {
            return null;
        }
    };
    (new Fleetbase\FleetOps\Jobs\ExportReportJob('e-1'))->handle($service);
})->throws(RuntimeException::class, 'not found in the cache');

test('expired export files are pruned daily', function () {
    $provider = reportCentreSource('Providers/FleetOpsServiceProvider.php');

    expect(class_exists(Fleetbase\FleetOps\Console\Commands\PruneReportExports::class))->toBeTrue()
        ->and($provider)->toContain('\Fleetbase\FleetOps\Console\Commands\PruneReportExports::class')
        ->and($provider)->toContain("\$schedule->command('fleetops:prune-report-exports')->daily()");
});
