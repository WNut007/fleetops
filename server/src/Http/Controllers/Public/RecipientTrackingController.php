<?php

namespace Fleetbase\FleetOps\Http\Controllers\Public;

use Fleetbase\FleetOps\Support\DriverChat;
use Fleetbase\FleetOps\Support\RecipientTracking;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\RateLimiter;

/**
 * The recipient's tracking page (mobile request 9): /track/{token}. The token is the credential
 * (see RecipientTracking); every route is rate limited per address (routes) and per token (here).
 * An unknown or expired token answers 410 (the page shows "this link has expired").
 */
class RecipientTrackingController extends Controller
{
    public const TOKEN_READS_PER_MINUTE = 300;
    public const TOKEN_SENDS_PER_MINUTE = 20;

    protected const MESSAGES = [
        'th' => [
            'expired'              => 'ลิงก์นี้หมดอายุแล้ว',
            'too_many'             => 'ใช้งานถี่เกินไป กรุณารอสักครู่',
            'chat_closed'          => 'ห้องแชทนี้ปิดแล้ว (ส่งของเสร็จเกิน 24 ชั่วโมง)',
            'chat_type_unknown'    => 'ส่งข้อความประเภทนี้ไม่ได้',
            'chat_text_required'   => 'กรุณาพิมพ์ข้อความ',
            'chat_text_too_long'   => 'ข้อความยาวได้ไม่เกิน :max ตัวอักษร',
            'chat_photo_invalid'   => 'ไฟล์นี้ไม่ใช่รูปภาพที่รองรับ',
            'chat_photo_too_large' => 'รูปต้องไม่เกิน :max MB',
            'chat_message_unknown' => 'ไม่พบข้อความนี้ในห้องแชท',
            'chat_no_recipient'    => 'ห้องแชทนี้ยังไม่พร้อมสำหรับผู้รับ',
            'bad_location'         => 'ตำแหน่งไม่ถูกต้อง',
        ],
        'en' => [
            'expired'              => 'This link has expired.',
            'too_many'             => 'Too many requests. Please wait a moment.',
            'chat_closed'          => 'This chat has closed (delivered more than 24 hours ago).',
            'chat_type_unknown'    => 'This kind of message cannot be sent.',
            'chat_text_required'   => 'Type a message.',
            'chat_text_too_long'   => 'A message can be at most :max characters.',
            'chat_photo_invalid'   => 'This file is not a supported image.',
            'chat_photo_too_large' => 'The photo can be at most :max MB.',
            'chat_message_unknown' => 'This message is not in the chat.',
            'chat_no_recipient'    => 'This chat is not ready for the recipient yet.',
            'bad_location'         => 'The location is not valid.',
        ],
    ];

    /** GET track/{token}: the page (HTML), or the expired page. */
    public function page(Request $request, string $token): Response
    {
        $headers = [
            'Content-Type'            => 'text/html; charset=utf-8',
            'Cache-Control'           => 'no-store',
            'X-Robots-Tag'            => 'noindex, nofollow',
            'Referrer-Policy'         => 'no-referrer',
            'X-Content-Type-Options'  => 'nosniff',
            'X-Frame-Options'         => 'DENY',
            'Content-Security-Policy' => "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: http: https:; connect-src 'self'; frame-ancestors 'none'",
        ];

        if (!$this->hit($token, 'read', static::TOKEN_READS_PER_MINUTE)) {
            return response(static::expiredHtml(static::MESSAGES['th']['too_many']), 429, $headers);
        }
        if (!RecipientTracking::resolve($token)) {
            return response(static::expiredHtml(static::MESSAGES['th']['expired'] . ' / ' . static::MESSAGES['en']['expired']), 410, $headers);
        }

        $html = file_get_contents(__DIR__ . '/../../../../resources/views/track/page.html');

        return response(str_replace('__TOKEN__', htmlspecialchars($token, ENT_QUOTES), $html), 200, $headers);
    }

    /** GET track/{token}/state?viewer= : what the page shows. */
    public function state(Request $request, string $token): JsonResponse
    {
        if ($refusal = $this->guard($request, $token, 'read', static::TOKEN_READS_PER_MINUTE)) {
            return $refusal;
        }
        $room = RecipientTracking::resolve($token);
        if (!$room) {
            return $this->error($request, 'expired', 410);
        }

        return $this->json(RecipientTracking::state($room, $request->query('viewer')));
    }

    /** GET track/{token}/messages?after= : the room's messages, oldest first. */
    public function messages(Request $request, string $token): JsonResponse
    {
        if ($refusal = $this->guard($request, $token, 'read', static::TOKEN_READS_PER_MINUTE)) {
            return $refusal;
        }
        $room = RecipientTracking::resolve($token);
        if (!$room) {
            return $this->error($request, 'expired', 410);
        }

        $after    = filled($request->query('after')) ? (string) $request->query('after') : null;
        $messages = RecipientTracking::messages($room, $after);

        return $messages === null ? $this->error($request, 'chat_message_unknown', 422) : $this->json($messages);
    }

    /** POST track/{token}/messages {type: text|photo|location, …} → 201; 409 closed; 422 input. */
    public function send(Request $request, string $token): JsonResponse
    {
        if ($refusal = $this->guard($request, $token, 'send', static::TOKEN_SENDS_PER_MINUTE)) {
            return $refusal;
        }
        $room = RecipientTracking::resolve($token);
        if (!$room) {
            return $this->error($request, 'expired', 410);
        }
        if ($room['closed']) {
            return $this->error($request, 'chat_closed', 409);
        }

        [$message, $error, $replace] = RecipientTracking::send($room, $request->all());
        if ($error) {
            return $this->error($request, $error, 422, $replace);
        }

        return $this->json(RecipientTracking::presentMessage($message, $room, RecipientTracking::recipientParticipant($room)), 201);
    }

    public static function expiredHtml(string $text): string
    {
        $text = htmlspecialchars($text, ENT_QUOTES);

        return '<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
            . '<meta name="robots" content="noindex"><title>ShipCode</title>'
            . '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;700&display=swap">'
            . '<style>body{margin:0;font-family:Anuphan,system-ui,sans-serif;background:#F4F6F8;color:#14191A}header{background:#0B1F3A;color:#fff;padding:12px 16px;font-weight:700}header b{color:#F26B1D}'
            . 'main{max-width:560px;margin:24px auto;padding:0 12px}.card{background:#fff;border:1px solid #E3E7EC;border-radius:4px;padding:32px 16px;text-align:center;font-size:18px;font-weight:700;color:#0B1F3A}</style></head>'
            . '<body><header>Ship<b>Code</b></header><main><div class="card">' . $text . '</div></main></body></html>';
    }

    protected function guard(Request $request, string $token, string $kind, int $perMinute): ?JsonResponse
    {
        if (!RecipientTracking::isTokenShaped($token)) {
            return $this->error($request, 'expired', 410);
        }

        return $this->hit($token, $kind, $perMinute) ? null : $this->error($request, 'too_many', 429);
    }

    protected function hit(string $token, string $kind, int $perMinute): bool
    {
        $key = 'track-token:' . $kind . ':' . sha1($token);
        if (RateLimiter::tooManyAttempts($key, $perMinute)) {
            return false;
        }
        RateLimiter::hit($key, 60);

        return true;
    }

    protected function error(Request $request, string $key, int $status, array $replace = []): JsonResponse
    {
        $lang    = str_starts_with(strtolower((string) $request->header('Accept-Language')), 'en') ? 'en' : 'th';
        $message = static::MESSAGES[$lang][$key] ?? static::MESSAGES['th'][$key] ?? $key;
        foreach ($replace as $name => $value) {
            $message = str_replace(':' . $name, (string) $value, $message);
        }

        return $this->json(['errors' => [$message], 'code' => $key], $status);
    }

    protected function json($data, int $status = 200): JsonResponse
    {
        return response()->json($data, $status, ['Cache-Control' => 'no-store', 'X-Robots-Tag' => 'noindex']);
    }
}
