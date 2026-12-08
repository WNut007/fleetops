<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\Models\ChatAttachment;
use Fleetbase\Models\ChatChannel;
use Fleetbase\Models\ChatMessage;
use Fleetbase\Models\ChatParticipant;
use Fleetbase\Models\ChatReceipt;
use Fleetbase\Models\File;
use Fleetbase\Models\User;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * The console's side of the driver chat (cc-web-chat.md): the same core chat channels the driver app uses
 * (DriverChat), read and answered by the office. No schema of its own — channel / message meta only.
 *
 * Office unread is shared by the office staff: the driver's messages newer than the office's last reply or the
 * last driver message any office participant has read ("ต้องตอบ"). The header badge counts rooms with unread.
 */
class OfficeDriverChat extends DriverChat
{
    public const ACTIVE_STATUSES  = ['dispatched', 'started', 'enroute', 'driver_enroute', 'arrived', 'en_route'];
    public const LIST_LIMIT       = 300;
    public const RECIPIENT_DAYS   = 7;
    public const OFFICE_PHOTO_EXT = ['jpg', 'jpeg', 'png', 'webp'];

    /** The kind of the room being presented (office | recipient): decides who a non-driver sender is. */
    public ?string $roomKind = null;

    // -----------------------------------------------------------------------------------------
    // Lists (company-wide)
    // -----------------------------------------------------------------------------------------

    /**
     * The company's driver office rooms as the console lists them, with the badge numbers.
     *
     * @return array{rooms: array, unread_rooms: int, online_drivers: int}
     */
    public static function officeRooms(string $companyUuid): array
    {
        $channels = ChatChannel::where('company_uuid', $companyUuid)
            ->where('meta->driver_chat', static::KIND_OFFICE)
            ->orderByDesc('updated_at')
            ->limit(static::LIST_LIMIT)
            ->get();

        $drivers = Driver::where('company_uuid', $companyUuid)
            ->whereIn('uuid', $channels->map(fn ($channel) => data_get($channel->meta, 'driver_uuid'))->filter()->unique()->values())
            ->with(['user', 'vehicle', 'company'])
            ->get()
            ->keyBy('uuid');

        $lastSeen = static::lastPositionTimes($drivers->keys());

        $rooms = $channels->map(function (ChatChannel $channel) use ($drivers, $lastSeen) {
            $driver = $drivers->get(data_get($channel->meta, 'driver_uuid'));
            if (!$driver) {
                return null;
            }

            return (new static($driver))->presentOfficeRoom($channel, $lastSeen[$driver->uuid] ?? null);
        })->filter()->values();

        return [
            'rooms'          => $rooms->all(),
            'unread_rooms'   => $rooms->filter(fn ($room) => $room['unread'] > 0)->count(),
            'online_drivers' => $rooms->filter(fn ($room) => $room['driver']['online'])->count(),
        ];
    }

    /** Recipient rooms of the company with activity in the last days, read-only for the office. */
    public static function recipientRoomsList(string $companyUuid): array
    {
        $since    = Carbon::now()->subDays(static::RECIPIENT_DAYS);
        $channels = ChatChannel::where('company_uuid', $companyUuid)
            ->where('meta->driver_chat', static::KIND_RECIPIENT)
            ->where('updated_at', '>=', $since)
            ->orderByDesc('updated_at')
            ->limit(static::LIST_LIMIT)
            ->get();

        $drivers = Driver::where('company_uuid', $companyUuid)
            ->whereIn('uuid', $channels->map(fn ($channel) => data_get($channel->meta, 'driver_uuid'))->filter()->unique()->values())
            ->with(['user', 'vehicle'])
            ->get()
            ->keyBy('uuid');
        $orders = Order::where('company_uuid', $companyUuid)
            ->whereIn('uuid', $channels->map(fn ($channel) => data_get($channel->meta, 'order_uuid'))->filter()->unique()->values())
            ->with(['trackingNumber'])
            ->get()
            ->keyBy('uuid');
        $places = \Fleetbase\FleetOps\Models\Place::whereIn('uuid', $channels->map(fn ($channel) => data_get($channel->meta, 'stop_place_uuid'))->filter()->unique()->values())
            ->get()
            ->keyBy('uuid');

        return $channels->map(function (ChatChannel $channel) use ($drivers, $orders, $places) {
            $driver = $drivers->get(data_get($channel->meta, 'driver_uuid'));
            if (!$driver) {
                return null;
            }
            $chat  = new static($driver);
            $chat->roomKind = static::KIND_RECIPIENT;
            $last  = $chat->messageQuery($channel)->with(['attachments.file'])->orderByDesc('id')->first();
            $order = $orders->get(data_get($channel->meta, 'order_uuid'));
            $place = $places->get(data_get($channel->meta, 'stop_place_uuid'));

            return [
                'id'               => $channel->public_id,
                'kind'             => static::KIND_RECIPIENT,
                'read_only'        => true,
                'title'            => $channel->name,
                'driver'           => $chat->presentDriver(null),
                'vehicle'          => ['plate' => data_get($driver, 'vehicle.plate_number')],
                'order'            => $order ? ['id' => $order->public_id, 'status' => $order->status, 'tracking' => $order->trackingNumber?->tracking_number] : null,
                'stop'             => $place ? ['id' => $place->public_id, 'name' => $place->name] : null,
                'unread'           => 0,
                'last_message'     => $last ? $chat->presentOfficeMessage($last) : null,
                'last_activity_at' => ($last?->created_at ?? $channel->created_at)?->toIso8601String(),
            ];
        })->filter()->values()->all();
    }

    /** A driver chat room of the company by its public id: [channel, OfficeDriverChat] or [null, null]. */
    public static function find(string $companyUuid, string $id): array
    {
        $channel = ChatChannel::where('company_uuid', $companyUuid)
            ->where(fn ($query) => $query->where('public_id', $id)->orWhere('uuid', $id))
            ->whereIn('meta->driver_chat', [static::KIND_OFFICE, static::KIND_RECIPIENT])
            ->first();
        $driver = $channel ? Driver::where('company_uuid', $companyUuid)->where('uuid', data_get($channel->meta, 'driver_uuid'))->with(['user', 'vehicle', 'company'])->first() : null;

        if (!$driver) {
            return [null, null];
        }
        $chat           = new static($driver);
        $chat->roomKind = data_get($channel->meta, 'driver_chat');

        return [$channel, $chat];
    }

    /** The latest position time per driver uuid (one grouped query). */
    public static function lastPositionTimes(Collection $driverUuids): array
    {
        if ($driverUuids->isEmpty()) {
            return [];
        }

        return DB::table('positions')
            ->whereIn('subject_uuid', $driverUuids->values()->all())
            ->groupBy('subject_uuid')
            ->select('subject_uuid', DB::raw('MAX(created_at) as at'))
            ->pluck('at', 'subject_uuid')
            ->map(fn ($at) => $at ? Carbon::parse($at)->toIso8601String() : null)
            ->all();
    }

    // -----------------------------------------------------------------------------------------
    // One room
    // -----------------------------------------------------------------------------------------

    public function presentOfficeRoom(ChatChannel $channel, ?string $lastSeenAt): array
    {
        $this->roomKind = static::KIND_OFFICE;
        $last = $this->messageQuery($channel)->with(['attachments.file'])->orderByDesc('id')->first();

        return [
            'id'               => $channel->public_id,
            'kind'             => static::KIND_OFFICE,
            'read_only'        => false,
            'title'            => $this->driverName(),
            'driver'           => $this->presentDriver($lastSeenAt),
            'vehicle'          => ['plate' => data_get($this->driver, 'vehicle.plate_number')],
            'order'            => $this->activeOrderSummary(),
            'unread'           => $this->officeUnreadCount($channel),
            'last_message'     => $last ? $this->presentOfficeMessage($last) : null,
            'last_activity_at' => ($last?->created_at ?? $channel->created_at)?->toIso8601String(),
        ];
    }

    public function presentDriver(?string $lastSeenAt): array
    {
        return [
            'id'           => $this->driver->public_id,
            'uuid'         => $this->driver->uuid,
            'name'         => $this->driverName(),
            'phone'        => data_get($this->driver, 'user.phone') ?: data_get($this->driver, 'phone'),
            'avatar_url'   => data_get($this->driver, 'user.avatar_url') ?: data_get($this->driver, 'photo_url'),
            'online'       => (bool) $this->driver->online,
            'last_seen_at' => $lastSeenAt,
            'location'     => static::pointOf($this->driver->location),
        ];
    }

    /**
     * The driver's current job for the room header / job strip: the first unfinished, dispatched order (one on the
     * road first), with the stop the driver is on and how many stops there are. ETA comes from orders/{id}/eta.
     */
    public function activeOrderSummary(): ?array
    {
        $open  = $this->ownOrders()->filter(fn (Order $order) => !in_array($order->status, static::FINISHED_STATUSES, true) && static::isDispatched($order));
        $order = $open->first(fn (Order $order) => in_array($order->status, static::ACTIVE_STATUSES, true)) ?? $open->first();
        if (!$order) {
            return null;
        }

        // each stop's done state read once (it is a tracking-status query per stop)
        $stops   = $this->payloadServiceStops($order->payload)->map(fn ($stop) => $stop + ['done' => $this->stopDoneAt(null, $stop) !== null])->values();
        $current = $order->payload?->current_waypoint_uuid;
        $done    = $stops->where('done', true)->count();
        $stop    = ($current ? $stops->first(fn ($stop) => $stop['place']->uuid === $current) : null)
            ?? $stops->first(fn ($stop) => !$stop['done']);

        return [
            'id'          => $order->public_id,
            'status'      => $order->status,
            'tracking'    => $order->trackingNumber?->tracking_number,
            'stop_index'  => $stop['sequence'] ?? min($done + 1, max($stops->count(), 1)),
            'stop_total'  => $stops->count(),
            'stops_done'  => $done,
            'stop_id'     => $stop ? $stop['place']->public_id : null,
            'stop_name'   => $stop ? ($stop['place']->name ?: $stop['place']->street1) : null,
            // the composer's "send a stop's location" list
            'stops'       => $stops->map(fn ($item) => [
                'id'       => $item['place']->public_id,
                'number'   => $item['sequence'],
                'name'     => $item['place']->name ?: $item['place']->street1,
                'role'     => $item['role'] ?? $item['type'] ?? null,
                'location' => static::pointOf($item['place']->location),
                'done'     => $item['done'],
            ])->values()->all(),
        ];
    }

    /** Messages (oldest first) from the office's side; null when the cursor names no message of the room. */
    public function officeMessages(ChatChannel $channel, ?string $after, ?string $before, int $limit): ?Collection
    {
        $query = $this->messageQuery($channel)->with(['attachments.file', 'receipts.participant', 'sender.user']);
        if ($after !== null) {
            $anchor = $this->messageId($channel, $after);
            if ($anchor === null) {
                return null;
            }

            return $query->where('id', '>', $anchor)->orderBy('id')->limit($limit)->get()->map(fn ($message) => $this->presentOfficeMessage($message))->values();
        }
        if ($before !== null) {
            $anchor = $this->messageId($channel, $before);
            if ($anchor === null) {
                return null;
            }
            $query->where('id', '<', $anchor);
        }

        return $query->orderByDesc('id')->limit($limit)->get()->reverse()->map(fn ($message) => $this->presentOfficeMessage($message))->values();
    }

    /** A message as the console shows it. sender_type: driver | office | recipient | system. */
    public function presentOfficeMessage(ChatMessage $message): array
    {
        $meta       = (array) ($message->meta ?? []);
        $type       = static::messageType($message);
        $senderUser = data_get($message, 'sender.user_uuid');
        $driverUser = $this->driver->user_uuid;
        $kind       = $this->roomKind ?? data_get($message, 'chatChannel.meta.driver_chat');
        $senderType = match (true) {
            $type === 'system'                                   => 'system',
            $senderUser !== null && $senderUser === $driverUser  => 'driver',
            data_get($message, 'sender.meta.role') === 'office'  => 'office',
            $kind === static::KIND_RECIPIENT                     => 'recipient',
            default                                              => 'office',
        };

        $readByDriverAt = null;
        if ($senderType === 'office') {
            $receipts       = collect($message->relationLoaded('receipts') ? $message->getRelation('receipts') : $message->receipts()->with('participant')->get());
            $readByDriverAt = $receipts->first(fn ($receipt) => data_get($receipt, 'participant.user_uuid') === $driverUser)?->read_at;
        }

        $photo = null;
        if ($type === 'photo') {
            $attachments = $message->relationLoaded('attachments') ? $message->getRelation('attachments') : $message->attachments()->with('file')->get();
            $photo       = data_get(collect($attachments)->first(), 'file.url');
        }

        $body = [
            'id'                => $message->public_id,
            'type'              => $type,
            'text'              => in_array($type, ['location', 'live_location'], true) || trim((string) $message->content) === '' ? null : (string) $message->content,
            'photo_url'         => $photo,
            'location'          => $type === 'location' ? static::locationOf($meta['location'] ?? null) : null,
            'live'              => null,
            'stop'              => isset($meta['stop']) && is_array($meta['stop']) ? $meta['stop'] : null,
            'sender_type'       => $senderType,
            'sender_name'       => $senderType === 'system' ? null : ($senderType === 'driver' ? $this->driverName() : (data_get($message, 'sender.user.name') ?: null)),
            'created_at'        => $message->created_at?->toIso8601String(),
            'read_by_driver_at' => $readByDriverAt ? Carbon::parse($readByDriverAt)->toIso8601String() : null,
            'pending'           => false,
        ];

        if ($type === 'live_location') {
            $live         = (array) ($meta['live'] ?? []);
            $active       = $this->liveIsActive($live);
            $location     = $active ? (static::pointOf($this->driver->location) ?? static::locationOf($live['last_location'] ?? null)) : static::locationOf($live['last_location'] ?? null);
            $untilStop    = $this->liveUntilStop($live);
            $body['location'] = $location;
            $body['live']     = [
                'active'      => $active,
                'expires_at'  => $live['expires_at'] ?? null,
                'stopped_at'  => $live['stopped_at'] ?? null,
                'until_stop'  => $untilStop,
                'distance_km' => $location && $untilStop && $untilStop['location'] ? round(static::distanceKm($location, $untilStop['location']), 1) : null,
            ];
        }

        return $body;
    }

    /** The stop a live share runs until: id, number, name, location (for the route dash on the card). */
    protected function liveUntilStop(array $live): ?array
    {
        $placeId = $live['until_stop'] ?? null;
        if (!$placeId) {
            return null;
        }
        $place = \Fleetbase\FleetOps\Models\Place::where('public_id', $placeId)->first();
        if (!$place) {
            return null;
        }
        $order  = !empty($live['until_stop_order']) ? Order::where('uuid', $live['until_stop_order'])->first() : null;
        $number = $order ? $this->payloadServiceStops($order->payload)->first(fn ($stop) => $stop['place']->uuid === $place->uuid)['sequence'] ?? null : null;

        return ['id' => $place->public_id, 'number' => $number, 'name' => $place->name ?: $place->street1, 'location' => static::pointOf($place->location)];
    }

    /** Straight-line distance in km (the card says "เหลือ ~N กม."; road distance needs the routing provider). */
    public static function distanceKm(array $a, array $b): float
    {
        $rad  = M_PI / 180;
        $dLat = ($b['lat'] - $a['lat']) * $rad;
        $dLng = ($b['lng'] - $a['lng']) * $rad;
        $h    = sin($dLat / 2) ** 2 + cos($a['lat'] * $rad) * cos($b['lat'] * $rad) * sin($dLng / 2) ** 2;

        return 6371 * 2 * atan2(sqrt($h), sqrt(1 - $h));
    }

    // -----------------------------------------------------------------------------------------
    // Unread / read (office)
    // -----------------------------------------------------------------------------------------

    /** The driver's messages newer than the office's last reply or last read. */
    public function officeUnreadCount(ChatChannel $channel): int
    {
        $driverParticipant = $this->driverParticipantOrNull($channel);
        if (!$driverParticipant) {
            return 0;
        }

        return $this->messageQuery($channel)
            ->where('sender_uuid', $driverParticipant->uuid)
            ->where('id', '>', $this->officeTouchedId($channel, $driverParticipant))
            ->count();
    }

    /** The id of the office's last reply, or of the last driver message an office participant has read. */
    protected function officeTouchedId(ChatChannel $channel, ChatParticipant $driverParticipant): int
    {
        $lastReply = (int) $this->messageQuery($channel)
            ->whereNotNull('sender_uuid')
            ->where('sender_uuid', '!=', $driverParticipant->uuid)
            ->max('id');
        $lastRead = (int) $this->messageQuery($channel)
            ->where('sender_uuid', $driverParticipant->uuid)
            ->whereHas('receipts', fn ($query) => $query->where('participant_uuid', '!=', $driverParticipant->uuid))
            ->max('id');

        return max($lastReply, $lastRead);
    }

    /** Marks the driver's messages up to `lastId` read by the signed-in office user. False when not a message here. */
    public function officeMarkRead(ChatChannel $channel, User $user, string $lastId): bool
    {
        $anchor = $this->messageId($channel, $lastId);
        if ($anchor === null) {
            return false;
        }

        $participant = $this->officeParticipant($channel, $user);
        $unread      = $this->messageQuery($channel)
            ->where('id', '<=', $anchor)
            ->whereNotNull('sender_uuid')
            ->where('sender_uuid', '!=', $participant->uuid)
            ->whereDoesntHave('receipts', fn ($query) => $query->where('participant_uuid', $participant->uuid))
            ->pluck('uuid');
        $now  = Carbon::now();
        $rows = $unread->map(fn ($uuid) => [
            'uuid'              => (string) Str::uuid(),
            'company_uuid'      => $channel->company_uuid,
            'participant_uuid'  => $participant->uuid,
            'chat_message_uuid' => $uuid,
            'read_at'           => $now,
            'created_at'        => $now,
            'updated_at'        => $now,
        ])->all();
        foreach (array_chunk($rows, 200) as $chunk) {
            ChatReceipt::insert($chunk);
        }

        return true;
    }

    // -----------------------------------------------------------------------------------------
    // Send (office)
    // -----------------------------------------------------------------------------------------

    /**
     * Checks the office's message: [input, null] or [[], error key]. Types: text, photo (an uploaded image),
     * location (lat / lng).
     */
    public static function officeInput(array $raw, ?UploadedFile $photo): array
    {
        $type = $raw['type'] ?? 'text';
        $text = isset($raw['text']) ? trim((string) $raw['text']) : null;
        if (!in_array($type, ['text', 'photo', 'location'], true)) {
            return [[], 'type'];
        }
        if ($text !== null && mb_strlen($text) > static::MAX_TEXT) {
            return [[], 'text_too_long'];
        }
        if ($type === 'text' && ($text === null || $text === '')) {
            return [[], 'text_required'];
        }
        if ($type === 'photo') {
            if (!$photo || !$photo->isValid() || !in_array(strtolower($photo->getClientOriginalExtension() ?: $photo->extension()), static::OFFICE_PHOTO_EXT, true)) {
                return [[], 'photo_invalid'];
            }
            if ($photo->getSize() > static::MAX_PHOTO_MB * 1024 * 1024) {
                return [[], 'photo_too_large'];
            }
        }
        if ($type === 'location' && !static::validPoint($raw['lat'] ?? null, $raw['lng'] ?? null)) {
            return [[], 'location_invalid'];
        }

        return [[
            'type'  => $type,
            'text'  => $text === '' ? null : $text,
            'photo' => $type === 'photo' ? $photo : null,
            'lat'   => $type === 'location' ? (float) $raw['lat'] : null,
            'lng'   => $type === 'location' ? (float) $raw['lng'] : null,
            'stop'  => isset($raw['stop']) && is_array($raw['stop']) ? array_intersect_key($raw['stop'], array_flip(['id', 'name', 'number'])) : null,
        ], null];
    }

    public function officeSend(ChatChannel $channel, User $user, array $input): ChatMessage
    {
        $sender = $this->officeParticipant($channel, $user);
        $disk   = config('filesystems.default');
        $bucket = config("filesystems.disks.{$disk}.bucket", config('filesystems.disks.s3.bucket'));

        $message = DB::transaction(function () use ($channel, $sender, $input, $disk, $bucket, $user) {
            $meta    = ['type' => $input['type']];
            $content = $input['text'] ?? '';
            if ($input['type'] === 'location') {
                $meta['location'] = ['lat' => $input['lat'], 'lng' => $input['lng']];
                $content          = 'ตำแหน่งจากออฟฟิศ: ' . static::mapsLink($input['lat'], $input['lng']);
                if ($input['stop']) {
                    $meta['stop'] = $input['stop'];
                }
            }

            $message = ChatMessage::create([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'sender_uuid'       => $sender->uuid,
                'content'           => $content,
                'meta'              => $meta,
            ]);

            if ($input['type'] === 'photo') {
                /** @var UploadedFile $photo */
                $photo = $input['photo'];
                $ext   = strtolower($photo->getClientOriginalExtension() ?: $photo->extension() ?: 'jpg');
                $path  = "uploads/{$channel->company_uuid}/chats/{$channel->public_id}/{$message->public_id}.{$ext}";
                Storage::disk($disk)->put($path, file_get_contents($photo->getRealPath()));
                $file = File::create([
                    'company_uuid'      => $channel->company_uuid,
                    'uploader_uuid'     => $user->uuid,
                    'name'              => basename($path),
                    'original_filename' => $photo->getClientOriginalName() ?: basename($path),
                    'extension'         => $ext,
                    'content_type'      => $photo->getMimeType() ?: 'image/jpeg',
                    'path'              => $path,
                    'bucket'            => $bucket,
                    'type'              => 'chat_attachment',
                    'size'              => $photo->getSize(),
                ]);
                ChatAttachment::create([
                    'company_uuid'      => $channel->company_uuid,
                    'chat_channel_uuid' => $channel->uuid,
                    'sender_uuid'       => $sender->uuid,
                    'chat_message_uuid' => $message->uuid,
                    'file_uuid'         => $file->uuid,
                ]);
            }

            return $message;
        });

        $channel->touch();
        try {
            $message->notifyParticipants();
        } catch (\Throwable $e) {
            // stored; a broadcast / push failure must not fail the send
            report($e);
        }

        return $message->refresh()->load(['attachments.file', 'receipts.participant', 'sender.user']);
    }

    /** The signed-in user's participant in the room (added as office staff on first use). */
    public function officeParticipant(ChatChannel $channel, User $user): ChatParticipant
    {
        $participant = ChatParticipant::where('chat_channel_uuid', $channel->uuid)->where('user_uuid', $user->uuid)->first();
        if (!$participant) {
            $participant = ChatParticipant::create([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'user_uuid'         => $user->uuid,
                'meta'              => ['role' => 'office'],
            ]);
        }

        return $participant;
    }

    protected function driverParticipantOrNull(ChatChannel $channel): ?ChatParticipant
    {
        return ChatParticipant::where('chat_channel_uuid', $channel->uuid)->where('user_uuid', $this->driver->user_uuid)->first();
    }
}
