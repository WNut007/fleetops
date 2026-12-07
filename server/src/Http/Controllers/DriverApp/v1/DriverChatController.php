<?php

namespace Fleetbase\FleetOps\Http\Controllers\DriverApp\v1;

use Fleetbase\FleetOps\Support\DriverChat;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The driver app's chat (mobile request 8): the office room and one room per recipient stop of the
 * driver's own orders. A room of anyone else (or of an order no longer the driver's) answers 404.
 * Storage and rules are in DriverChat.
 */
class DriverChatController extends DriverAppController
{
    protected const CHAT_MESSAGES = [
        'en' => [
            'chat_not_found'       => 'Chat not found.',
            'chat_closed'          => 'This chat has closed: the delivery was finished more than 24 hours ago.',
            'chat_type_unknown'    => 'This kind of message cannot be sent.',
            'chat_text_required'   => 'Type a message.',
            'chat_text_too_long'   => 'A message can be at most :max characters.',
            'chat_photo_invalid'   => 'The photo must be a JPEG image.',
            'chat_photo_too_large' => 'The photo can be at most :max MB.',
            'chat_message_unknown' => 'This message is not in the chat.',
            'chat_last_id_required' => 'Say up to which message was read.',
            'live_until_invalid'   => 'Choose 15, 30 or 60 minutes, or until arrival.',
            'live_no_gps'          => 'Your location has not reached the server yet. Turn on location and try again.',
            'live_no_stop'         => 'There is no stop you are heading to right now.',
            'live_stop_done'       => 'This stop is already done.',
        ],
        'th' => [
            'chat_not_found'       => 'ไม่พบห้องแชท',
            'chat_closed'          => 'ห้องแชทนี้ปิดแล้ว (ส่งของเสร็จเกิน 24 ชั่วโมง)',
            'chat_type_unknown'    => 'ส่งข้อความประเภทนี้ไม่ได้',
            'chat_text_required'   => 'กรุณาพิมพ์ข้อความ',
            'chat_text_too_long'   => 'ข้อความยาวได้ไม่เกิน :max ตัวอักษร',
            'chat_photo_invalid'   => 'รูปต้องเป็นไฟล์ JPEG',
            'chat_photo_too_large' => 'รูปต้องไม่เกิน :max MB',
            'chat_message_unknown' => 'ไม่พบข้อความนี้ในห้องแชท',
            'chat_last_id_required' => 'กรุณาระบุข้อความล่าสุดที่อ่านแล้ว',
            'live_until_invalid'   => 'กรุณาเลือก 15, 30, 60 นาที หรือจนถึงจุดส่ง',
            'live_no_gps'          => 'ยังไม่ได้รับตำแหน่งของคุณ กรุณาเปิด GPS แล้วลองใหม่',
            'live_no_stop'         => 'ตอนนี้ยังไม่มีจุดที่กำลังเดินทางไป',
            'live_stop_done'       => 'จุดนี้ทำเสร็จแล้ว',
        ],
    ];

    /**
     * GET chats → the driver's rooms (office first, open recipient rooms, closed ones); [] if none.
     */
    public function index(Request $request): JsonResponse
    {
        $chat = $this->chat($request);

        return response()->json($chat->rooms()->map(fn (array $room) => $chat->presentRoom($room))->values());
    }

    /**
     * GET chats/{id}/messages?after=&before=&limit=50 → messages oldest first.
     */
    public function messages(Request $request, string $id): JsonResponse
    {
        $chat = $this->chat($request);
        if (!$room = $chat->room($id)) {
            return $this->error('chat_not_found', 404, $this->requestLocale($request));
        }

        $limit    = max(1, min(DriverChat::MAX_PAGE_SIZE, (int) $request->query('limit', DriverChat::PAGE_SIZE)));
        $after    = filled($request->query('after')) ? (string) $request->query('after') : null;
        $before   = filled($request->query('before')) ? (string) $request->query('before') : null;
        $messages = $chat->messages($room, $after, $before, $limit);
        if ($messages === null) {
            return $this->error('chat_message_unknown', 422, $this->requestLocale($request));
        }

        return response()->json($messages);
    }

    /**
     * POST chats/{id}/messages {type: text|photo|location, …} → 201 message; 409 closed; 422 input.
     */
    public function send(Request $request, string $id): JsonResponse
    {
        $locale = $this->requestLocale($request);
        $chat   = $this->chat($request);
        if (!$room = $chat->room($id)) {
            return $this->error('chat_not_found', 404, $locale);
        }

        [$input, $errorKey, $replace] = DriverChat::messageInput($request->all());
        if ($errorKey) {
            return $this->error($errorKey, 422, $locale, $replace);
        }
        if ($room['closed']) {
            return $this->error('chat_closed', 409, $locale);
        }

        return response()->json($chat->presentMessage($chat->send($room, $input)), 201);
    }

    /**
     * POST chats/{id}/live-location {until: "arrival"|15|30|60} → 201 live_location message.
     */
    public function startLive(Request $request, string $id): JsonResponse
    {
        $locale = $this->requestLocale($request);
        $chat   = $this->chat($request);
        if (!$room = $chat->room($id)) {
            return $this->error('chat_not_found', 404, $locale);
        }

        $until = DriverChat::liveUntil($request->input('until'));
        if ($until === null) {
            return $this->error('live_until_invalid', 422, $locale);
        }
        if ($room['closed']) {
            return $this->error('chat_closed', 409, $locale);
        }

        [$message, $errorKey] = $chat->startLive($room, $until);
        if ($errorKey) {
            return $this->error($errorKey, 422, $locale);
        }

        return response()->json($chat->presentMessage($message), 201);
    }

    /**
     * DELETE chats/{id}/live-location → 200 the share, ended (or the last one; {} if never shared).
     */
    public function stopLive(Request $request, string $id): JsonResponse
    {
        $chat = $this->chat($request);
        if (!$room = $chat->room($id)) {
            return $this->error('chat_not_found', 404, $this->requestLocale($request));
        }

        $message = $chat->stopLive($room);

        return response()->json($message ? $chat->presentMessage($message) : new \stdClass());
    }

    /**
     * POST chats/{id}/read {last_id} → 204.
     */
    public function read(Request $request, string $id)
    {
        $locale = $this->requestLocale($request);
        $chat   = $this->chat($request);
        if (!$room = $chat->room($id)) {
            return $this->error('chat_not_found', 404, $locale);
        }

        $lastId = $request->input('last_id');
        if (!is_string($lastId) || trim($lastId) === '') {
            return $this->error('chat_last_id_required', 422, $locale);
        }
        if (!$chat->markRead($room, trim($lastId))) {
            return $this->error('chat_message_unknown', 422, $locale);
        }

        return response()->noContent();
    }

    protected function chat(Request $request): DriverChat
    {
        return new DriverChat($this->driver($request)->loadMissing(['user', 'company']));
    }

    protected function error(string $key, int $status, string $locale, array $replace = []): JsonResponse
    {
        if (!isset(static::CHAT_MESSAGES['en'][$key])) {
            return parent::error($key, $status, $locale, $replace);
        }

        $message = static::CHAT_MESSAGES[$locale][$key] ?? static::CHAT_MESSAGES['en'][$key];
        foreach ($replace as $name => $value) {
            $message = str_replace(':' . $name, (string) $value, $message);
        }

        return response()->json(['errors' => [$message], 'code' => $key], $status);
    }
}
