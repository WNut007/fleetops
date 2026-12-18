<?php

use Fleetbase\FleetOps\Http\Controllers\Public\RecipientTrackingController;
use Fleetbase\FleetOps\Support\DriverChat;
use Fleetbase\FleetOps\Support\RecipientTracking;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;

/**
 * Mobile request 9 (recipient tracking page + SMS link): token shape, link expiry, the Thai SMS
 * text, the timeline and its time format, the recipient's message input (text cleaned, photos
 * re-encoded without EXIF), ETA, viewer counting, and the expired/malformed link answers.
 */
function fleetops_track_jpeg_with_exif(): string
{
    $image = imagecreatetruecolor(40, 30);
    imagefill($image, 0, 0, imagecolorallocate($image, 200, 30, 30));
    ob_start();
    imagejpeg($image, null, 90);
    $jpeg = ob_get_clean();
    // an APP1 "Exif" segment right after SOI, as a phone camera writes it (GPS lives in there)
    $exif = "Exif\x00\x00" . 'MM' . str_repeat("\x00", 8) . 'GPSLatitude13.7466';

    return substr($jpeg, 0, 2) . "\xFF\xE1" . pack('n', strlen($exif) + 2) . $exif . substr($jpeg, 2);
}

function fleetops_track_event(string $scope, string $code, string $at, array $extra = []): array
{
    return ['scope' => $scope, 'code' => $code, 'complete' => $extra['complete'] ?? false, 'at' => Carbon::parse($at)] + $extra;
}

test('tokens are 22-64 letters and digits only', function () {
    expect(RecipientTracking::isTokenShaped(str_repeat('a', 32)))->toBeTrue()
        ->and(RecipientTracking::isTokenShaped('Ab3' . str_repeat('x', 19)))->toBeTrue()
        ->and(RecipientTracking::isTokenShaped('DSV4662029274TH'))->toBeFalse()
        ->and(RecipientTracking::isTokenShaped(str_repeat('a', 31) . '/'))->toBeFalse()
        ->and(RecipientTracking::isTokenShaped(str_repeat('a', 65)))->toBeFalse()
        ->and(RecipientTracking::TOKEN_LENGTH)->toBeGreaterThanOrEqual(22);
});

test('the link expires 7 days after the stop is done, never before it is done', function () {
    expect(RecipientTracking::expiresAt(Carbon::parse('2026-12-06 19:44:25'))->toIso8601String())->toBe('2026-12-13T19:44:25+00:00')
        ->and(RecipientTracking::expiresAt(null))->toBeNull();
});

test('the SMS text is the agreed Thai sentence with the tracking number and link', function () {
    expect(RecipientTracking::smsText('DSV4662029274TH', 'http://host/track/abc'))
        ->toBe('ShipCode: พัสดุ DSV4662029274TH กำลังจัดส่ง ติดตามและแชทกับคนขับ: http://host/track/abc');
});

test('phone numbers in a provider error are masked before logging', function () {
    expect(RecipientTracking::maskNumbers("The 'To' number +66 81-234-5678 is not valid (21211)"))
        ->toBe("The 'To' number <number> is not valid (21211)")
        ->and(RecipientTracking::maskNumbers('Authenticate'))->toBe('Authenticate');
});

test('times read as "7 ธ.ค. 2026 14:05" in Bangkok time, 24 h, Christian year', function () {
    $at = Carbon::parse('2026-12-07T07:05:00Z');

    expect(RecipientTracking::formatTime($at, 'th'))->toBe('7 ธ.ค. 2026 14:05')
        ->and(RecipientTracking::formatTime($at, 'en'))->toBe('7 Dec 2026 14:05')
        ->and(RecipientTracking::formatTime(Carbon::parse('2026-01-31T18:30:00Z'), 'th'))->toBe('1 ก.พ. 2026 01:30');
});

test('the timeline follows the recipient\'s own stop and ignores other stops', function () {
    $events = collect([
        fleetops_track_event('order', 'STARTED', '2026-12-07T07:00:00Z'),
        fleetops_track_event('stop', 'PICKED_UP', '2026-12-07T07:10:00Z', ['role' => 'pickup', 'sequence' => 1, 'complete' => true]),
        fleetops_track_event('stop', 'ENROUTE', '2026-12-07T07:12:00Z', ['role' => 'dropoff', 'sequence' => 2]),
        fleetops_track_event('stop', 'DELIVERED', '2026-12-07T07:30:00Z', ['role' => 'dropoff', 'sequence' => 2, 'complete' => true]),
        fleetops_track_event('stop', 'ENROUTE', '2026-12-07T07:31:00Z', ['role' => 'dropoff', 'sequence' => 3]),
    ]);

    $mine  = RecipientTracking::timeline($events, 3);
    $other = RecipientTracking::timeline($events, 2);

    expect(array_column($mine, 'key'))->toBe(['started', 'picked_up', 'on_the_way', 'delivered'])
        ->and(array_column($mine, 'done'))->toBe([true, true, true, false])
        ->and($mine[2]['at_text']['th'])->toBe('7 ธ.ค. 2026 14:31')
        ->and($mine[2]['at'])->toBe('2026-12-07T07:31:00+00:00')
        ->and(array_column($other, 'done'))->toBe([true, true, true, true])
        ->and($other[3]['at_text']['th'])->toBe('7 ธ.ค. 2026 14:30');
});

test('a failed hand-over shows as failed, not delivered', function () {
    $events = collect([fleetops_track_event('stop', 'DELIVERY_FAILED', '2026-12-07T08:00:00Z', ['role' => 'dropoff', 'sequence' => 2, 'complete' => true])]);

    expect(RecipientTracking::timeline($events, 2)[3]['key'])->toBe('failed');
});

test('a stop with an installation shows it being done, then accepted', function () {
    $at     = fn (string $code, string $time, array $more = []) => fleetops_track_event('stop', $code, "2026-12-07T{$time}Z", ['role' => 'dropoff', 'sequence' => 2] + $more);
    $events = collect([$at('ARRIVED', '07:00:00'), $at('DELIVERED', '07:10:00'), $at('INSTALLING', '07:20:00')]);

    $working  = RecipientTracking::timeline($events, 2, true);
    $accepted = RecipientTracking::timeline($events->push($at('INSTALLED', '08:00:00'), $at('ACCEPTED', '08:10:00', ['complete' => true])), 2, true);

    expect(array_column($working, 'key'))->toBe(['started', 'picked_up', 'on_the_way', 'installing', 'installed', 'delivered'])
        ->and($working[3]['done'])->toBeTrue()
        ->and($working[5]['done'])->toBeFalse()
        ->and($accepted[4]['label']['th'])->toBe('ติดตั้งเสร็จแล้ว')
        ->and($accepted[5]['done'])->toBeTrue();
});

test('first names drop Thai titles and the surname', function () {
    expect(RecipientTracking::firstName('คุณสมชาย ใจดี (QA)'))->toBe('สมชาย')
        ->and(RecipientTracking::firstName('นางสาว มาลี ตรงเวลา'))->toBe('มาลี')
        ->and(RecipientTracking::firstName('Somchai Jaidee'))->toBe('Somchai')
        ->and(RecipientTracking::firstName('  '))->toBeNull()
        ->and(RecipientTracking::firstName(null))->toBeNull();
});

test('the ETA is a straight-line estimate at city speed', function () {
    $eta = RecipientTracking::eta(['lat' => 13.7462, 'lng' => 100.5347], ['lat' => 13.7307, 'lng' => 100.5698]);

    expect($eta['estimate'])->toBeTrue()
        ->and($eta['distance_m'])->toBeGreaterThan(4000)->toBeLessThan(4300)
        ->and($eta['minutes'])->toBe(10)
        ->and(RecipientTracking::eta(null, ['lat' => 1, 'lng' => 1]))->toBeNull();
});

test('recipient text is cleaned and limited', function () {
    [$input]         = RecipientTracking::messageInput(['type' => 'text', 'text' => "  <b>วางไว้หน้าบ้าน</b>\u{0007}\r\n\n\n\nขอบคุณ  "]);
    [, $long]        = RecipientTracking::messageInput(['type' => 'text', 'text' => str_repeat('ก', 1001)]);
    [, $empty]       = RecipientTracking::messageInput(['type' => 'text', 'text' => "\u{0000} "]);
    [, $type]        = RecipientTracking::messageInput(['type' => 'live_location']);
    [$place]         = RecipientTracking::messageInput(['type' => 'location', 'lat' => 13.7, 'lng' => 100.5]);
    [, $badPlace]    = RecipientTracking::messageInput(['type' => 'location', 'lat' => 'x', 'lng' => 100.5]);

    // the page shows text with textContent: markup stays literal text, nothing is executed
    expect($input['text'])->toBe("<b>วางไว้หน้าบ้าน</b>\n\nขอบคุณ")
        ->and($long)->toBe('chat_text_too_long')
        ->and($empty)->toBe('chat_text_required')
        ->and($type)->toBe('chat_type_unknown')
        ->and($place)->toMatchArray(['type' => 'location', 'lat' => 13.7, 'lng' => 100.5])
        ->and($badPlace)->toBe('bad_location');
});

test('a recipient photo is re-encoded as a JPEG without its EXIF/GPS block', function () {
    $original = fleetops_track_jpeg_with_exif();
    expect($original)->toContain('GPSLatitude');

    [$input, $error] = RecipientTracking::messageInput(['type' => 'photo', 'photo' => 'data:image/jpeg;base64,' . base64_encode($original), 'text' => 'หน้าบ้าน']);

    expect($error)->toBeNull()
        ->and($input['photo'])->toStartWith("\xFF\xD8\xFF")
        ->and($input['photo'])->not->toContain('Exif')
        ->and($input['photo'])->not->toContain('GPSLatitude')
        ->and($input['text'])->toBe('หน้าบ้าน');
});

test('a large photo is scaled to 1600 px and other image types are accepted', function () {
    $image = imagecreatetruecolor(3200, 1000);
    ob_start();
    imagepng($image);
    $png = ob_get_clean();

    [$input] = RecipientTracking::messageInput(['type' => 'photo', 'photo' => 'data:image/png;base64,' . base64_encode($png)]);
    $size    = getimagesizefromstring($input['photo']);

    expect($size[0])->toBe(1600)->and($size[1])->toBe(500)->and($size['mime'])->toBe('image/jpeg');
});

test('non-images and other data URLs are refused', function () {
    [, $text] = RecipientTracking::messageInput(['type' => 'photo', 'photo' => 'data:text/html;base64,' . base64_encode('<script>')]);
    [, $junk] = RecipientTracking::messageInput(['type' => 'photo', 'photo' => base64_encode('hello')]);
    [, $none] = RecipientTracking::messageInput(['type' => 'photo']);

    expect([$text, $junk, $none])->toBe(['chat_photo_invalid', 'chat_photo_invalid', 'chat_photo_invalid']);
});

test('live viewers are those seen in the last minute', function () {
    $now = 1_000_000;

    expect(DriverChat::viewerCount(['a' => $now - 5, 'b' => $now - 59, 'c' => $now - 61], $now))->toBe(2)
        ->and(DriverChat::viewerCount([], $now))->toBe(0)
        ->and(DriverChat::viewerCount(['legacy-list'], $now))->toBe(0);
});

test('a malformed token answers 410 without a lookup', function () {
    $controller = new RecipientTrackingController();
    $state      = $controller->state(Request::create('/track/x/state', 'GET', [], [], [], ['HTTP_ACCEPT_LANGUAGE' => 'th']), 'DSV4662029274TH');
    $send       = $controller->send(Request::create('/track/x/messages', 'POST', ['type' => 'text', 'text' => 'hi'], [], [], ['HTTP_ACCEPT_LANGUAGE' => 'en']), 'short');

    expect($state->getStatusCode())->toBe(410)
        ->and($state->getData(true))->toBe(['errors' => ['ลิงก์นี้หมดอายุแล้ว'], 'code' => 'expired'])
        ->and($send->getStatusCode())->toBe(410)
        ->and($send->getData(true)['errors'])->toBe(['This link has expired.']);
});

test('the expired page escapes its text', function () {
    $html = RecipientTrackingController::expiredHtml('<img src=x onerror=alert(1)>');

    expect($html)->toContain('&lt;img src=x onerror=alert(1)&gt;')->not->toContain('<img src=x');
});

test('every page message has Thai and English text', function () {
    $messages = (new ReflectionClassConstant(RecipientTrackingController::class, 'MESSAGES'))->getValue();

    expect(array_keys($messages['th']))->toEqual(array_keys($messages['en']));
});

test('every class the routes file names exists', function () {
    preg_match_all('/([\w\x5C]+)::class/', file_get_contents(__DIR__ . '/../../../src/routes.php'), $matches);

    $missing = array_values(array_filter(array_unique($matches[1]), fn ($class) => !class_exists($class)));

    expect($matches[1])->not->toBeEmpty()->and($missing)->toBe([]);
});
