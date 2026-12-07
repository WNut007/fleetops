<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Support\DriverChat;
use Fleetbase\FleetOps\Support\RecipientTracking;
use Fleetbase\Models\ChatMessage;
use Fleetbase\Support\Auth;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;

/**
 * Console side of request 9: per stop of an order, the recipient's tracking link (copy), its SMS
 * status and "Resend SMS", and the stop's recipient room, read-only.
 */
class RecipientLinkController extends Controller
{
    /** GET orders/{id}/recipient-links */
    public function index(Request $request, string $id): JsonResponse
    {
        if (!$this->allowed('view')) {
            return response()->json(['errors' => ['You are not allowed to view this order.']], 403);
        }
        [$order, $chat] = $this->context($id);
        if (!$order) {
            return response()->json(['errors' => ['Order not found.']], 404);
        }
        if (!$chat) {
            return response()->json(['stops' => [], 'reason' => 'no_driver']);
        }

        return response()->json([
            'stops'          => $chat->recipientRoomsFor($order)->map(fn (array $room) => $this->present($room))->values(),
            'sms_configured' => RecipientTracking::smsConfigured(),
        ]);
    }

    /** POST orders/{id}/recipient-links/{stopId}/sms */
    public function resend(Request $request, string $id, string $stopId): JsonResponse
    {
        if (!$this->allowed('update')) {
            return response()->json(['errors' => ['You are not allowed to update this order.']], 403);
        }
        [$order, $chat] = $this->context($id);
        $room = $chat ? $chat->recipientRoomsFor($order)->first(fn ($room) => $room['stop']['place']->public_id === $stopId) : null;
        if (!$room) {
            return response()->json(['errors' => ['Stop not found.']], 404);
        }

        $status = RecipientTracking::sendLink($room, true);
        $room['channel']->refresh();

        return response()->json(['status' => $status, 'stop' => $this->present($room)]);
    }

    /** GET orders/{id}/recipient-rooms/{roomId}/messages — read-only. */
    public function messages(Request $request, string $id, string $roomId): JsonResponse
    {
        if (!$this->allowed('view')) {
            return response()->json(['errors' => ['You are not allowed to view this order.']], 403);
        }
        [$order, $chat] = $this->context($id);
        $room = $chat ? $chat->recipientRoomsFor($order)->first(fn ($room) => $room['channel']->public_id === $roomId) : null;
        if (!$room) {
            return response()->json(['errors' => ['Chat not found.']], 404);
        }

        $driverUser = $chat->driver->user_uuid;
        $messages   = ChatMessage::where('chat_channel_uuid', $room['channel']->uuid)->with(['attachments.file'])->orderByDesc('id')->limit(200)->get()->reverse()->values();

        return response()->json($messages->map(function (ChatMessage $message) use ($driverUser) {
            $type = DriverChat::messageType($message);
            $from = $type === 'system' ? 'system' : (data_get($message, 'sender.user_uuid') === $driverUser ? 'driver' : 'recipient');

            return [
                'id'          => $message->public_id,
                'type'        => $type,
                'from'        => $from,
                'sender_name' => $type === 'system' ? 'ระบบ' : data_get($message, 'sender.user.name'),
                'text'        => in_array($type, ['location', 'live_location'], true) || trim((string) $message->content) === '' ? null : (string) $message->content,
                'photo_url'   => $type === 'photo' ? data_get(collect($message->attachments)->first(), 'file.url') : null,
                'location'    => $type === 'location' ? DriverChat::locationOf(data_get($message->meta, 'location')) : DriverChat::locationOf(data_get($message->meta, 'live.last_location')),
                'created_at'  => $message->created_at?->toIso8601String(),
            ];
        }));
    }

    protected function present(array $room): array
    {
        $channel = $room['channel'];
        $token   = RecipientTracking::token($channel);
        $sms     = (array) data_get($channel->meta, 'sms', []);

        return [
            'stop_id'         => $room['stop']['place']->public_id,
            'stop_number'     => $room['stop']['sequence'],
            'place_name'      => $room['stop']['place']->name,
            'recipient_name'  => DriverChat::recipientName($room['stop']),
            'has_phone'       => DriverChat::recipientPhone($room['stop']) !== null,
            'room_id'         => $channel->public_id,
            'link'            => RecipientTracking::link($token),
            'link_expires_at' => RecipientTracking::expiresAt($room['done_at'])?->toIso8601String(),
            'closed'          => $room['closed'],
            'closes_at'       => $room['closes_at']?->toIso8601String(),
            'sms'             => ($sms['token'] ?? null) === $token ? ['status' => $sms['status'] ?? null, 'at' => $sms['at'] ?? null] : null,
            'messages'        => ChatMessage::where('chat_channel_uuid', $channel->uuid)->count(),
        ];
    }

    /** [order in the session's company, DriverChat of its assigned driver or null] */
    protected function context(string $id): array
    {
        $order = Order::where('company_uuid', session('company'))
            ->where(fn ($query) => $query->where('public_id', $id)->orWhere('uuid', $id))
            ->with(['trackingNumber', 'payload', 'customer'])
            ->first();
        if (!$order || !$order->driver_assigned_uuid) {
            return [$order, null];
        }
        $driver = Driver::where('uuid', $order->driver_assigned_uuid)->with(['user', 'company'])->first();

        return [$order, $driver ? new DriverChat($driver) : null];
    }

    protected function allowed(string $action): bool
    {
        $user = request()->user();

        return ($user && method_exists($user, 'isAdmin') && $user->isAdmin()) || Auth::can("fleet-ops {$action} order");
    }
}
