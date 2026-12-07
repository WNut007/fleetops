<?php

use Fleetbase\FleetOps\Http\Controllers\DriverApp\v1\DriverChatController;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Support\DriverChat;
use Fleetbase\Models\ChatChannel;
use Fleetbase\Models\ChatMessage;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * Mobile request 8 (driver chat): /driver/v1/chats. Checks the input rules and Thai refusals, the
 * room rules (close after 24 h, hide after 7 days), the Thai job-event texts per recipient, and the
 * status codes the app relies on (404 not own, 409 closed, [] for no rooms).
 */
class FleetOpsDriverChatFake extends DriverChat
{
    public array $rooms = [];
    public array $sent  = [];

    public function rooms(): Collection
    {
        return collect($this->rooms);
    }

    public function room(string $id): ?array
    {
        return collect($this->rooms)->first(fn ($room) => $room['channel']->public_id === $id);
    }

    public function presentRoom(array $room): array
    {
        return ['id' => $room['channel']->public_id, 'kind' => $room['kind'], 'closed' => $room['closed']];
    }

    public function send(array $room, array $input): ChatMessage
    {
        $this->sent[] = $input;

        return new ChatMessage();
    }

    public function presentMessage(ChatMessage $message): array
    {
        return ['id' => 'chat_message_new', 'type' => end($this->sent)['type'] ?? 'text'];
    }
}

class FleetOpsDriverChatControllerProbe extends DriverChatController
{
    public FleetOpsDriverChatFake $fake;

    protected function chat(Request $request): DriverChat
    {
        return $this->fake;
    }

    protected function requestLocale(Request $request): string
    {
        return 'th';
    }
}

class FleetOpsDriverChatMessageFake extends ChatMessage
{
    public function getAttribute($key)
    {
        if ($this->relationLoaded($key)) {
            return $this->getRelation($key);
        }
        if ($key === 'meta') {
            return json_decode($this->attributes['meta'] ?? 'null', true);
        }

        return $this->attributes[$key] ?? null;
    }
}

function fleetops_chat_room(string $id, string $kind = 'recipient', bool $closed = false): array
{
    $channel = new ChatChannel();
    $channel->setRawAttributes(['public_id' => $id], true);

    return ['channel' => $channel, 'kind' => $kind, 'order' => null, 'stop' => null, 'done_at' => null, 'closes_at' => null, 'closed' => $closed];
}

function fleetops_chat_controller(array $rooms = []): FleetOpsDriverChatControllerProbe
{
    $driver = new Driver();
    $driver->setRawAttributes(['uuid' => 'driver-uuid', 'company_uuid' => 'company-uuid', 'user_uuid' => 'user-uuid'], true);
    $controller        = new FleetOpsDriverChatControllerProbe();
    $controller->fake  = new FleetOpsDriverChatFake($driver);
    $controller->fake->rooms = $rooms;

    return $controller;
}

function fleetops_chat_jpeg(int $padding = 16): string
{
    return "\xFF\xD8\xFF\xE0" . str_repeat("\x00", $padding) . "\xFF\xD9";
}

test('text, photo and location messages are accepted', function () {
    [$text]  = DriverChat::messageInput(['type' => 'text', 'text' => '  ถึงแล้วครับ  ']);
    [$photo] = DriverChat::messageInput(['type' => 'photo', 'photo' => 'data:image/jpeg;base64,' . base64_encode(fleetops_chat_jpeg()), 'text' => 'หน้าบ้าน']);
    [$bare]  = DriverChat::messageInput(['type' => 'photo', 'photo' => base64_encode(fleetops_chat_jpeg())]);
    [$place] = DriverChat::messageInput(['type' => 'location', 'lat' => '13.7466', 'lng' => 100.5393]);

    expect($text)->toBe(['type' => 'text', 'text' => 'ถึงแล้วครับ'])
        ->and($photo)->toMatchArray(['type' => 'photo', 'text' => 'หน้าบ้าน', 'photo' => fleetops_chat_jpeg()])
        ->and($bare['text'])->toBeNull()
        ->and($place)->toBe(['type' => 'location', 'text' => null, 'lat' => 13.7466, 'lng' => 100.5393]);
});

test('each broken message rule has its own error', function (array $raw, string $key) {
    [, $error] = DriverChat::messageInput($raw);

    expect($error)->toBe($key);
})->with([
    'unknown type'     => [['type' => 'sticker', 'text' => 'x'], 'chat_type_unknown'],
    'system by app'    => [['type' => 'system', 'text' => 'x'], 'chat_type_unknown'],
    'live by POST'     => [['type' => 'live_location'], 'chat_type_unknown'],
    'empty text'       => [['type' => 'text', 'text' => '   '], 'chat_text_required'],
    'text not string'  => [['type' => 'text', 'text' => ['x']], 'chat_text_required'],
    'text too long'    => [['type' => 'text', 'text' => str_repeat('ก', 2001)], 'chat_text_too_long'],
    'PNG photo'        => [['type' => 'photo', 'photo' => 'data:image/png;base64,' . base64_encode("\x89PNG\r\n")], 'chat_photo_invalid'],
    'no photo'         => [['type' => 'photo'], 'chat_photo_invalid'],
    'not an image'     => [['type' => 'photo', 'photo' => base64_encode('hello')], 'chat_photo_invalid'],
    'location missing' => [['type' => 'location', 'lat' => 13.7], 'bad_location'],
    'location 0,0'     => [['type' => 'location', 'lat' => 0, 'lng' => 0], 'bad_location'],
    'location range'   => [['type' => 'location', 'lat' => 91, 'lng' => 100], 'bad_location'],
]);

test('a photo over 10 MB is refused', function () {
    [, $error, $replace] = DriverChat::messageInput(['type' => 'photo', 'photo' => base64_encode(fleetops_chat_jpeg(10 * 1024 * 1024))]);

    expect($error)->toBe('chat_photo_too_large')->and($replace)->toBe(['max' => 10]);
});

test('live sharing runs 15, 30 or 60 minutes or until arrival', function () {
    expect(DriverChat::liveUntil('arrival'))->toBe('arrival')
        ->and(DriverChat::liveUntil(15))->toBe(15)
        ->and(DriverChat::liveUntil('30'))->toBe(30)
        ->and(DriverChat::liveUntil(60))->toBe(60)
        ->and(DriverChat::liveUntil(45))->toBeNull()
        ->and(DriverChat::liveUntil('forever'))->toBeNull()
        ->and(DriverChat::liveUntil(null))->toBeNull()
        ->and(DriverChat::liveUntil(15.5))->toBeNull();
});

test('a recipient room closes 24 h after its stop is done and is hidden after 7 days', function () {
    $done = Carbon::parse('2026-12-06 19:44:25');

    expect(DriverChat::closesAt($done)->toIso8601String())->toBe('2026-12-07T19:44:25+00:00')
        ->and(DriverChat::closesAt(null))->toBeNull()
        ->and(DriverChat::isHidden($done, Carbon::parse('2026-12-13 19:44:24')))->toBeFalse()
        ->and(DriverChat::isHidden($done, Carbon::parse('2026-12-13 19:44:25')))->toBeTrue()
        ->and(DriverChat::isHidden(null, Carbon::parse('2030-01-01')))->toBeFalse();
});

test('job events read in Thai from the recipient\'s point of view', function () {
    $own = 3;
    $say = fn (array $event) => DriverChat::eventText($event, $own);

    expect($say(['scope' => 'order', 'code' => 'STARTED']))->toBe('คนขับเริ่มงานแล้ว')
        ->and($say(['scope' => 'order', 'code' => 'DISPATCHED']))->toBeNull()
        ->and($say(['scope' => 'order', 'code' => 'CANCELED']))->toBe('งานนี้ถูกยกเลิก')
        ->and($say(['scope' => 'stop', 'role' => 'pickup', 'sequence' => 1, 'code' => 'ARRIVED']))->toBe('คนขับถึงจุดรับของแล้ว')
        ->and($say(['scope' => 'stop', 'role' => 'pickup', 'sequence' => 1, 'code' => 'PICKED_UP', 'complete' => true]))->toBe('คนขับรับของแล้ว กำลังออกเดินทาง')
        ->and($say(['scope' => 'stop', 'role' => 'pickup', 'sequence' => 1, 'code' => 'ENROUTE']))->toBeNull()
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 2, 'code' => 'DELIVERED', 'complete' => true]))->toBe('ส่งจุดที่ 2 แล้ว')
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 2, 'code' => 'ENROUTE']))->toBeNull()
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 2, 'code' => 'FAILED', 'complete' => true]))->toBeNull()
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 3, 'code' => 'ENROUTE']))->toBe('คนขับกำลังเดินทางมาที่จุดของคุณ')
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 3, 'code' => 'ARRIVED']))->toBe('คนขับถึงจุดส่งของคุณแล้ว')
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 3, 'code' => 'DELIVERED', 'complete' => true]))->toBe('ส่งของถึงคุณเรียบร้อยแล้ว')
        ->and($say(['scope' => 'stop', 'role' => 'dropoff', 'sequence' => 3, 'code' => 'DELIVERY_FAILED', 'complete' => true]))->toBe('ส่งของไม่สำเร็จ คนขับจะติดต่อกลับ');
});

test('a stored message reads as the app\'s type; console messages are text or photo', function () {
    $make = function (?array $meta, array $attachments = []) {
        $message = new FleetOpsDriverChatMessageFake();
        $message->setRawAttributes(['meta' => $meta === null ? null : json_encode($meta)], true);
        $message->setRelation('attachments', collect($attachments));

        return $message;
    };

    expect(DriverChat::messageType($make(['type' => 'location'])))->toBe('location')
        ->and(DriverChat::messageType($make(['type' => 'live_location'])))->toBe('live_location')
        ->and(DriverChat::messageType($make(['system' => true, 'kind' => 'job_event'])))->toBe('system')
        ->and(DriverChat::messageType($make(null)))->toBe('text')
        ->and(DriverChat::messageType($make(null, [new stdClass()])))->toBe('photo')
        ->and(DriverChat::messageType($make(['type' => 'bogus'])))->toBe('text');
});

test('map links and stored locations', function () {
    expect(DriverChat::mapsLink(13.74661234, 100.5393))->toBe('https://www.google.com/maps/search/?api=1&query=13.746612,100.5393')
        ->and(DriverChat::locationOf(['lat' => '13.7', 'lng' => '100.5']))->toBe(['lat' => 13.7, 'lng' => 100.5])
        ->and(DriverChat::locationOf(['lat' => 0, 'lng' => 0]))->toBeNull()
        ->and(DriverChat::locationOf(null))->toBeNull();
});

test('GET chats answers [] when the driver has no rooms (not 404)', function () {
    $response = fleetops_chat_controller()->index(Request::create('/driver/v1/chats'));

    expect($response->getStatusCode())->toBe(200)->and($response->getData(true))->toBe([]);
});

test('GET chats lists the rooms in the order given', function () {
    $response = fleetops_chat_controller([fleetops_chat_room('chat_office', 'office'), fleetops_chat_room('chat_r1')])->index(Request::create('/driver/v1/chats'));

    expect($response->getData(true))->toBe([
        ['id' => 'chat_office', 'kind' => 'office', 'closed' => false],
        ['id' => 'chat_r1', 'kind' => 'recipient', 'closed' => false],
    ]);
});

test('a room that is not the driver\'s answers 404 in Thai on every route', function () {
    $controller = fleetops_chat_controller([fleetops_chat_room('chat_mine')]);
    $responses  = [
        $controller->messages(Request::create('/x'), 'chat_other'),
        $controller->send(Request::create('/x', 'POST', ['type' => 'text', 'text' => 'hi']), 'chat_other'),
        $controller->startLive(Request::create('/x', 'POST', ['until' => 15]), 'chat_other'),
        $controller->stopLive(Request::create('/x', 'DELETE'), 'chat_other'),
        $controller->read(Request::create('/x', 'POST', ['last_id' => 'm1']), 'chat_other'),
    ];

    foreach ($responses as $response) {
        expect($response->getStatusCode())->toBe(404)
            ->and($response->getData(true))->toBe(['errors' => ['ไม่พบห้องแชท'], 'code' => 'chat_not_found']);
    }
});

test('a closed room refuses messages and live sharing with 409 in Thai', function () {
    $controller = fleetops_chat_controller([fleetops_chat_room('chat_done', 'recipient', true)]);
    $send       = $controller->send(Request::create('/x', 'POST', ['type' => 'text', 'text' => 'สวัสดี']), 'chat_done');
    $live       = $controller->startLive(Request::create('/x', 'POST', ['until' => 'arrival']), 'chat_done');

    expect($send->getStatusCode())->toBe(409)
        ->and($send->getData(true))->toBe(['errors' => ['ห้องแชทนี้ปิดแล้ว (ส่งของเสร็จเกิน 24 ชั่วโมง)'], 'code' => 'chat_closed'])
        ->and($live->getStatusCode())->toBe(409)
        ->and($controller->fake->sent)->toBe([]);
});

test('bad input answers 422 in Thai; a good message 201', function () {
    $controller = fleetops_chat_controller([fleetops_chat_room('chat_open')]);
    $empty      = $controller->send(Request::create('/x', 'POST', ['type' => 'text', 'text' => ' ']), 'chat_open');
    $until      = $controller->startLive(Request::create('/x', 'POST', ['until' => 5]), 'chat_open');
    $read       = $controller->read(Request::create('/x', 'POST', []), 'chat_open');
    $ok         = $controller->send(Request::create('/x', 'POST', ['type' => 'text', 'text' => 'ถึงแล้ว']), 'chat_open');

    expect($empty->getStatusCode())->toBe(422)
        ->and($empty->getData(true))->toBe(['errors' => ['กรุณาพิมพ์ข้อความ'], 'code' => 'chat_text_required'])
        ->and($until->getData(true)['code'])->toBe('live_until_invalid')
        ->and($until->getStatusCode())->toBe(422)
        ->and($read->getData(true)['code'])->toBe('chat_last_id_required')
        ->and($ok->getStatusCode())->toBe(201)
        ->and($controller->fake->sent)->toBe([['type' => 'text', 'text' => 'ถึงแล้ว']]);
});

test('every chat message has Thai and English text', function () {
    $messages = (new ReflectionClassConstant(DriverChatController::class, 'CHAT_MESSAGES'))->getValue();

    expect(array_keys($messages['th']))->toEqual(array_keys($messages['en']));
});
