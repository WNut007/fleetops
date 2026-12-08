<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Support\DriverChat;
use Fleetbase\FleetOps\Support\OfficeDriverChat;
use Fleetbase\Support\Auth;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;

/**
 * The console's driver chat panel (cc-web-chat.md): the driver office rooms with what the list and the room header
 * need, messages with before / after cursors, office replies and read marks; recipient rooms read-only.
 * The console polls: the list every 20 s, an open room every 5 s.
 */
class DriverChatOfficeController extends Controller
{
    /** GET driver-chats — {rooms, unread_rooms, online_drivers} */
    public function index(Request $request): JsonResponse
    {
        if (!$this->allowed('view')) {
            return $this->forbidden();
        }

        return response()->json(OfficeDriverChat::officeRooms(session('company')));
    }

    /** GET driver-chats/recipient-rooms — read-only rooms between drivers and recipients (last days). */
    public function recipientRooms(Request $request): JsonResponse
    {
        if (!$this->allowed('view')) {
            return $this->forbidden();
        }

        return response()->json(['rooms' => OfficeDriverChat::recipientRoomsList(session('company'))]);
    }

    /** GET driver-chats/{id} — one room as the list shows it (office rooms). */
    public function show(Request $request, string $id): JsonResponse
    {
        if (!$this->allowed('view')) {
            return $this->forbidden();
        }
        [$channel, $chat] = OfficeDriverChat::find(session('company'), $id);
        if (!$channel || $chat->roomKind !== DriverChat::KIND_OFFICE) {
            return $this->notFound();
        }
        $lastSeen = OfficeDriverChat::lastPositionTimes(collect([$chat->driver->uuid]));

        return response()->json($chat->presentOfficeRoom($channel, $lastSeen[$chat->driver->uuid] ?? null));
    }

    /** GET driver-chats/{id}/messages?before=&after=&limit= — oldest first, 50 by default. */
    public function messages(Request $request, string $id): JsonResponse
    {
        if (!$this->allowed('view')) {
            return $this->forbidden();
        }
        [$channel, $chat] = OfficeDriverChat::find(session('company'), $id);
        if (!$channel) {
            return $this->notFound();
        }

        $limit    = max(1, min((int) $request->input('limit', DriverChat::PAGE_SIZE), DriverChat::MAX_PAGE_SIZE));
        $messages = $chat->officeMessages($channel, $request->input('after'), $request->input('before'), $limit);
        if ($messages === null) {
            return response()->json(['errors' => ['Message not found.']], 404);
        }

        return response()->json([
            'messages'  => $messages,
            'read_only' => $chat->roomKind !== DriverChat::KIND_OFFICE,
            'has_more'  => $request->input('after') === null && $messages->count() >= $limit,
        ]);
    }

    /** POST driver-chats/{id}/messages — type text | photo (multipart "photo") | location (lat, lng). */
    public function send(Request $request, string $id): JsonResponse
    {
        if (!$this->allowed('view')) {
            return $this->forbidden();
        }
        [$channel, $chat] = OfficeDriverChat::find(session('company'), $id);
        if (!$channel) {
            return $this->notFound();
        }
        if ($chat->roomKind !== DriverChat::KIND_OFFICE) {
            return response()->json(['errors' => ['This room is read-only for the office.'], 'code' => 'read_only'], 403);
        }

        [$input, $error] = OfficeDriverChat::officeInput($request->all(), $request->file('photo'));
        if ($error) {
            return response()->json(['errors' => [$error], 'code' => $error], 422);
        }

        $message = $chat->officeSend($channel, $request->user(), $input);

        return response()->json(['message' => $chat->presentOfficeMessage($message)], 201);
    }

    /** POST driver-chats/{id}/read {last_id} — the signed-in user read the driver's messages up to last_id. */
    public function read(Request $request, string $id): JsonResponse
    {
        if (!$this->allowed('view')) {
            return $this->forbidden();
        }
        [$channel, $chat] = OfficeDriverChat::find(session('company'), $id);
        if (!$channel) {
            return $this->notFound();
        }
        if ($chat->roomKind !== DriverChat::KIND_OFFICE) {
            return response()->json(['status' => 'read_only']);
        }
        $lastId = (string) $request->input('last_id', '');
        if ($lastId === '' || !$chat->officeMarkRead($channel, $request->user(), $lastId)) {
            return response()->json(['errors' => ['Message not found.']], 404);
        }

        return response()->json(['status' => 'ok', 'unread' => $chat->officeUnreadCount($channel)]);
    }

    protected function allowed(string $action): bool
    {
        $user = request()->user();

        return ($user && method_exists($user, 'isAdmin') && $user->isAdmin()) || Auth::can("fleet-ops {$action} driver");
    }

    protected function forbidden(): JsonResponse
    {
        return response()->json(['errors' => ['You are not allowed to use the driver chat.']], 403);
    }

    protected function notFound(): JsonResponse
    {
        return response()->json(['errors' => ['Chat not found.']], 404);
    }
}
