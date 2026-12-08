<?php

use Fleetbase\FleetOps\Http\Controllers\DriverApp\v1\DriverAppController;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Issue;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\Models\File;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;

/**
 * Mobile request 6 (Report an issue): POST/GET /driver/v1/issues. Checks the input rules and their
 * Thai messages, the refusal of an order that is not the driver's, and the shape the app reads.
 */
class FleetOpsDriverIssueController extends DriverAppController
{
    public ?Order $order = null;

    protected function driver(Request $request): Driver
    {
        $driver = new Driver();
        $driver->setRawAttributes(['uuid' => 'driver-uuid', 'company_uuid' => 'company-uuid', 'user_uuid' => 'user-uuid'], true);

        return $driver;
    }

    protected function ownOrder(Request $request, string $id): ?Order
    {
        return $this->order;
    }

    protected function requestLocale(Request $request): string
    {
        return 'th';
    }
}

class FleetOpsDriverIssueFake extends Issue
{
    public function getAttribute($key)
    {
        if ($this->relationLoaded($key)) {
            return $this->getRelation($key);
        }
        if ($key === 'created_at') {
            return Carbon::parse($this->attributes['created_at']);
        }
        if ($key === 'meta') {
            return json_decode($this->attributes['meta'] ?? '{}', true);
        }

        return $this->attributes[$key] ?? null;
    }
}

class FleetOpsDriverIssueFileFake extends File
{
    public function getAttribute($key)
    {
        return $this->attributes[$key] ?? null;
    }
}

function fleetops_issue_jpeg(int $padding = 16): string
{
    return "\xFF\xD8\xFF\xE0" . str_repeat("\x00", $padding) . "\xFF\xD9";
}

function fleetops_issue_post(array $body, ?Order $order = null): array
{
    $controller        = new FleetOpsDriverIssueController();
    $controller->order = $order;
    $response          = $controller->reportIssue(Request::create('/driver/v1/issues', 'POST', $body));

    return [$response->getStatusCode(), $response->getData(true)];
}

test('a report with type, priority, order and a JPEG data URL photo is accepted', function () {
    [$input, $error] = DriverAppController::issueInput([
        'category' => 'driver', 'type' => 'vehicle_breakdown', 'priority' => 'high', 'report' => '  ยางแตก  ',
        'order_id' => 'order_6htw8lqe3f', 'photos' => ['data:image/jpeg;base64,' . base64_encode(fleetops_issue_jpeg())],
    ]);

    expect($error)->toBeNull()
        ->and($input)->toMatchArray(['category' => 'driver', 'type' => 'vehicle_breakdown', 'priority' => 'high', 'report' => 'ยางแตก', 'order_id' => 'order_6htw8lqe3f'])
        ->and($input['photos'])->toBe([fleetops_issue_jpeg()]);
});

test('category, priority, order and photos are optional', function () {
    [$input, $error] = DriverAppController::issueInput(['type' => 'traffic', 'report' => 'รถติดหนัก', 'order_id' => '']);

    expect($error)->toBeNull()
        ->and($input)->toMatchArray(['category' => 'driver', 'priority' => 'medium', 'order_id' => null, 'photos' => []]);
});

test('each broken rule has its own error', function (array $raw, string $key) {
    [, $error] = DriverAppController::issueInput($raw + ['type' => 'accident', 'report' => 'ชน']);

    expect($error)->toBe($key);
})->with([
    'missing report'   => [['report' => '   '], 'issue_report_required'],
    'report not text'  => [['report' => ['x']], 'issue_report_required'],
    'report too long'  => [['report' => str_repeat('ก', 5001)], 'issue_report_too_long'],
    'missing type'     => [['type' => null], 'issue_type_unknown'],
    'unknown type'     => [['type' => 'flat_tyre'], 'issue_type_unknown'],
    'unknown category' => [['category' => 'vehicle'], 'issue_category_unknown'],
    'unknown priority' => [['priority' => 'urgent'], 'issue_priority_unknown'],
    'four photos'      => [['photos' => array_fill(0, 4, base64_encode(fleetops_issue_jpeg()))], 'issue_too_many_photos'],
    'PNG data URL'     => [['photos' => ['data:image/png;base64,' . base64_encode("\x89PNG\r\n")]], 'issue_photo_invalid'],
    'not an image'     => [['photos' => ['data:image/jpeg;base64,' . base64_encode('hello')]], 'issue_photo_invalid'],
    'not Base64'       => [['photos' => ['data:image/jpeg;base64,***']], 'issue_photo_invalid'],
    'photos not list'  => [['photos' => 'abc'], 'issue_photo_invalid'],
]);

test('a photo over 10 MB is refused', function () {
    [, $error, $replace] = DriverAppController::issueInput([
        'type' => 'damaged_goods', 'report' => 'กล่องแตก', 'photos' => [base64_encode(fleetops_issue_jpeg(10 * 1024 * 1024))],
    ]);

    expect($error)->toBe('issue_photo_too_large')->and($replace)->toBe(['max' => 10]);
});

test('POST answers 422 in Thai for a missing report or an unknown type', function () {
    [$status, $body]     = fleetops_issue_post(['type' => 'accident']);
    [$typeStatus, $type] = fleetops_issue_post(['type' => 'meteor', 'report' => 'x']);

    expect($status)->toBe(422)
        ->and($body)->toBe(['errors' => ['กรุณาระบุรายละเอียดปัญหา'], 'code' => 'issue_report_required'])
        ->and($typeStatus)->toBe(422)
        ->and($type)->toBe(['errors' => ['กรุณาเลือกประเภทปัญหา'], 'code' => 'issue_type_unknown']);
});

test('POST answers 403 in Thai for an order that is not the driver\'s', function () {
    [$status, $body] = fleetops_issue_post(['type' => 'failed_delivery', 'report' => 'ไม่มีคนรับ', 'order_id' => 'order_of_someone_else']);

    expect($status)->toBe(403)
        ->and($body)->toBe(['errors' => ['ออเดอร์นี้ไม่ได้มอบหมายให้คุณ'], 'code' => 'issue_order_forbidden']);
});

test('an issue is shown in the app\'s terms: category = group, type = kind, with its order and photos', function () {
    $issue = new FleetOpsDriverIssueFake();
    $issue->setRawAttributes([
        'public_id' => 'issue_qa1', 'type' => 'driver', 'category' => 'vehicle_breakdown', 'priority' => 'high', 'status' => 'pending',
        'title' => 'รถเสีย · DSV4662029274TH', 'report' => 'ยางแตก', 'created_at' => '2026-12-07 10:00:00', 'meta' => '{"source":"driver_app"}',
    ], true);
    $order = new Order();
    $order->setRawAttributes(['public_id' => 'order_6htw8lqe3f'], true);
    $file = new FleetOpsDriverIssueFileFake();
    $file->setRawAttributes(['public_id' => 'file_1', 'url' => 'https://files.test/issue-1.jpg', 'created_at' => '2026-12-07 10:00:00'], true);
    $issue->setRelation('order', $order);
    $issue->setRelation('files', collect([$file]));

    expect(DriverAppController::presentIssue($issue))->toMatchArray([
        'id' => 'issue_qa1', 'category' => 'driver', 'type' => 'vehicle_breakdown', 'priority' => 'high', 'status' => 'pending',
        'report' => 'ยางแตก', 'order_id' => 'order_6htw8lqe3f', 'photos' => [['id' => 'file_1', 'url' => 'https://files.test/issue-1.jpg']],
    ])->and(DriverAppController::presentIssue($issue)['created_at'])->toStartWith('2026-12-07T10:00:00');
});

test('every issue message and type label has Thai and English text', function () {
    $messages = (new ReflectionClassConstant(DriverAppController::class, 'MESSAGES'))->getValue();
    $keys     = array_merge(
        ['issue_report_required', 'issue_report_too_long', 'issue_type_unknown', 'issue_category_unknown', 'issue_priority_unknown',
            'issue_order_forbidden', 'issue_too_many_photos', 'issue_photo_invalid', 'issue_photo_too_large'],
        array_map(fn ($type) => 'issue_type.' . $type, DriverAppController::ISSUE_TYPES)
    );

    foreach ($keys as $key) {
        expect($messages['th'])->toHaveKey($key)->and($messages['en'])->toHaveKey($key);
    }
});
