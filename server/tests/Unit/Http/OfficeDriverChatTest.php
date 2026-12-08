<?php

use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Support\DriverChat;
use Fleetbase\FleetOps\Support\OfficeDriverChat;
use Fleetbase\Models\ChatMessage;
use Fleetbase\Models\ChatParticipant;
use Fleetbase\Models\ChatReceipt;
use Fleetbase\Models\User;
use Illuminate\Http\UploadedFile;

/**
 * Console driver chat panel (cc-web-chat.md), office side: input rules for office replies, who sent each message
 * (driver / office / recipient / system), "อ่านแล้ว" from the driver's receipt, the photo's stop caption and the
 * live card's distance. No database: models carry their relations in memory.
 */
class FleetOpsOfficeChatModelFake extends ChatMessage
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

class FleetOpsOfficeChatParticipantFake extends ChatParticipant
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

class FleetOpsOfficeChatReceiptFake extends ChatReceipt
{
    public function getAttribute($key)
    {
        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }
}

function fleetops_office_chat(string $kind = 'office'): OfficeDriverChat
{
    $user = new User();
    $user->setRawAttributes(['uuid' => 'driver-user', 'name' => 'สมชาย ขับดี'], true);
    $driver = new Driver();
    $driver->setRawAttributes(['uuid' => 'driver-uuid', 'company_uuid' => 'company-uuid', 'user_uuid' => 'driver-user'], true);
    $driver->setRelation('user', $user);
    $chat           = new OfficeDriverChat($driver);
    $chat->roomKind = $kind;

    return $chat;
}

function fleetops_office_participant(string $userUuid, ?string $role = null, ?string $name = null): ChatParticipant
{
    $participant = new FleetOpsOfficeChatParticipantFake();
    $participant->setRawAttributes(['uuid' => 'p-' . $userUuid, 'user_uuid' => $userUuid, 'meta' => json_encode($role ? ['role' => $role] : [])], true);
    $user = new User();
    $user->setRawAttributes(['uuid' => $userUuid, 'name' => $name], true);
    $participant->setRelation('user', $user);

    return $participant;
}

function fleetops_office_message(array $meta, ?ChatParticipant $sender, string $content = 'ข้อความ', array $receipts = []): ChatMessage
{
    $message = new FleetOpsOfficeChatModelFake();
    $message->setRawAttributes(['public_id' => 'chat_message_1', 'content' => $content, 'meta' => json_encode($meta), 'sender_uuid' => $sender?->uuid], true);
    $message->setRelation('sender', $sender);
    $message->setRelation('attachments', collect());
    $message->setRelation('receipts', collect($receipts));

    return $message;
}

function fleetops_office_receipt(ChatParticipant $participant, string $readAt): ChatReceipt
{
    $receipt = new FleetOpsOfficeChatReceiptFake();
    $receipt->setRawAttributes(['read_at' => $readAt], true);
    $receipt->setRelation('participant', $participant);

    return $receipt;
}

test('office replies: text, photo and location are accepted', function () {
    $photo = UploadedFile::fake()->create('หน้าร้าน.jpg', 120, 'image/jpeg');

    [$text]  = OfficeDriverChat::officeInput(['type' => 'text', 'text' => '  รับทราบครับ  '], null);
    [$image] = OfficeDriverChat::officeInput(['type' => 'photo', 'text' => 'ประตูหลัง'], $photo);
    [$place] = OfficeDriverChat::officeInput(['type' => 'location', 'lat' => '13.7466', 'lng' => 100.5393, 'stop' => ['id' => 'place_1', 'name' => 'ร้าน A', 'number' => 3, 'x' => 'drop']], null);

    expect($text)->toMatchArray(['type' => 'text', 'text' => 'รับทราบครับ', 'photo' => null])
        ->and($image['type'])->toBe('photo')->and($image['photo'])->toBe($photo)->and($image['text'])->toBe('ประตูหลัง')
        ->and($place)->toMatchArray(['type' => 'location', 'lat' => 13.7466, 'lng' => 100.5393, 'stop' => ['id' => 'place_1', 'name' => 'ร้าน A', 'number' => 3]]);
});

test('each broken office reply has its own error', function (array $raw, ?UploadedFile $photo, string $key) {
    [, $error] = OfficeDriverChat::officeInput($raw, $photo);

    expect($error)->toBe($key);
})->with([
    'unknown type'  => [['type' => 'sticker', 'text' => 'x'], null, 'type'],
    'live by office' => [['type' => 'live_location'], null, 'type'],
    'empty text'    => [['type' => 'text', 'text' => '  '], null, 'text_required'],
    'text too long' => [['type' => 'text', 'text' => str_repeat('ก', 2001)], null, 'text_too_long'],
    'no photo'      => [['type' => 'photo'], null, 'photo_invalid'],
    'not an image'  => [['type' => 'photo'], UploadedFile::fake()->create('a.pdf', 10, 'application/pdf'), 'photo_invalid'],
    'photo > 10 MB' => [['type' => 'photo'], UploadedFile::fake()->create('a.jpg', 10 * 1024 + 1, 'image/jpeg'), 'photo_too_large'],
    'bad location'  => [['type' => 'location', 'lat' => 0, 'lng' => 0], null, 'location_invalid'],
]);

test('who sent a message: driver, office staff, recipient or system', function () {
    $office    = fleetops_office_chat();
    $recipient = fleetops_office_chat(DriverChat::KIND_RECIPIENT);

    $fromDriver = $office->presentOfficeMessage(fleetops_office_message(['type' => 'text'], fleetops_office_participant('driver-user', null, 'สมชาย ขับดี')));
    $fromStaff  = $office->presentOfficeMessage(fleetops_office_message(['type' => 'text'], fleetops_office_participant('staff-user', 'office', 'คุณแอน')));
    $legacy     = $office->presentOfficeMessage(fleetops_office_message(['type' => 'text'], fleetops_office_participant('staff-2', null, 'คุณบี')));
    $fromRecip  = $recipient->presentOfficeMessage(fleetops_office_message(['type' => 'text'], fleetops_office_participant('customer', null, 'ลูกค้า')));
    $system     = $recipient->presentOfficeMessage(fleetops_office_message(['type' => 'system'], null, 'คนขับถึงจุดส่งแล้ว'));

    expect($fromDriver)->toMatchArray(['sender_type' => 'driver', 'sender_name' => 'สมชาย ขับดี', 'text' => 'ข้อความ'])
        ->and($fromStaff)->toMatchArray(['sender_type' => 'office', 'sender_name' => 'คุณแอน'])
        ->and($legacy['sender_type'])->toBe('office')
        ->and($fromRecip['sender_type'])->toBe('recipient')
        ->and($system)->toMatchArray(['sender_type' => 'system', 'sender_name' => null, 'text' => 'คนขับถึงจุดส่งแล้ว']);
});

test('an office message is read when the driver has a receipt for it (not another staff member)', function () {
    $chat   = fleetops_office_chat();
    $staff  = fleetops_office_participant('staff-user', 'office', 'คุณแอน');
    $driver = fleetops_office_participant('driver-user');
    $other  = fleetops_office_participant('staff-2', 'office');

    $unread = $chat->presentOfficeMessage(fleetops_office_message(['type' => 'text'], $staff, 'ได้ครับ', [fleetops_office_receipt($other, '2026-12-09 10:00:00')]));
    $read   = $chat->presentOfficeMessage(fleetops_office_message(['type' => 'text'], $staff, 'ได้ครับ', [fleetops_office_receipt($driver, '2026-12-09 10:05:00')]));

    expect($unread['read_by_driver_at'])->toBeNull()
        ->and($read['read_by_driver_at'])->toStartWith('2026-12-09T10:05:00');
});

test('a location message carries its point and the stop it was sent for', function () {
    $message = fleetops_office_chat()->presentOfficeMessage(fleetops_office_message(
        ['type' => 'location', 'location' => ['lat' => 13.75, 'lng' => 100.5], 'stop' => ['id' => 'place_1', 'number' => 2, 'name' => 'ร้าน A']],
        fleetops_office_participant('driver-user'),
        'ตำแหน่งของคนขับ: https://maps.google.com/?q=13.75,100.5'
    ));

    expect($message['type'])->toBe('location')
        ->and($message['text'])->toBeNull()
        ->and($message['location'])->toMatchArray(['lat' => 13.75, 'lng' => 100.5])
        ->and($message['stop'])->toBe(['id' => 'place_1', 'number' => 2, 'name' => 'ร้าน A']);
});

test('straight-line distance for the live card', function () {
    // Victory Monument -> Siam, about 2.3 km
    $km = OfficeDriverChat::distanceKm(['lat' => 13.7649, 'lng' => 100.5383], ['lat' => 13.7456, 'lng' => 100.5341]);

    expect($km)->toBeGreaterThan(2.0)->toBeLessThan(2.6)
        ->and(OfficeDriverChat::distanceKm(['lat' => 13.7, 'lng' => 100.5], ['lat' => 13.7, 'lng' => 100.5]))->toBe(0.0);
});
