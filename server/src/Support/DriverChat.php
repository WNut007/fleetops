<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\TrackingStatus;
use Fleetbase\LaravelMysqlSpatial\Types\Point;
use Fleetbase\Models\ChatAttachment;
use Fleetbase\Models\ChatChannel;
use Fleetbase\Models\ChatMessage;
use Fleetbase\Models\ChatParticipant;
use Fleetbase\Models\ChatReceipt;
use Fleetbase\Models\File;
use Fleetbase\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * The driver app's chat (mobile request 8), stored as core chat channels so the console's chat
 * tray shows the office room to the office staff, who answer it there.
 *
 * - Office room: one per driver, always open. Participants: the driver and the company's office
 *   users (users.type admin/user), re-synced at most every 10 minutes.
 * - Recipient room: one per drop-off stop with a recipient (a waypoint's customer, or the order's
 *   customer for payload.dropoff) on an order assigned to the driver, from dispatch. Closes 24 h
 *   after the stop is done (read-only), hidden 7 days after. Only the driver is a participant until
 *   the public tracking page (request 9) lets the recipient in; job events are posted into it as
 *   Thai system messages, read from the order's and its stops' tracking statuses.
 *
 * Channel meta `driver_chat` = office|recipient marks these rooms; `driver_uuid` is the owner, and a
 * recipient room also has `order_uuid` and `stop_place_uuid`. Message meta `type` is the app's
 * message type; a live location keeps its state in meta `live`.
 */
class DriverChat
{
    use ResolvesOrderServiceStops;

    public const KIND_OFFICE    = 'office';
    public const KIND_RECIPIENT = 'recipient';
    public const TYPES          = ['text', 'photo', 'location', 'live_location', 'system'];
    public const LIVE_MINUTES   = [15, 30, 60];

    public const CLOSE_AFTER_HOURS  = 24;
    public const HIDE_AFTER_DAYS    = 7;
    public const MAX_TEXT           = 2000;
    public const MAX_PHOTO_MB       = 10;
    public const PAGE_SIZE          = 50;
    public const MAX_PAGE_SIZE      = 100;
    public const MAX_ORDERS         = 30;
    public const OFFICE_SYNC_MINUTES = 10;

    /** users.type values that count as office staff for the office room. */
    public const OFFICE_USER_TYPES = ['admin', 'user'];

    protected const FINISHED_STATUSES = ['completed', 'canceled'];

    public function __construct(public Driver $driver)
    {
    }

    // -----------------------------------------------------------------------------------------
    // Rooms
    // -----------------------------------------------------------------------------------------

    /**
     * Every room of the driver that is not hidden: office first, then open recipient rooms (latest
     * activity first), then closed ones (most recently closed first). Each: ['channel', 'kind',
     * 'order', 'stop', 'recipient', 'done_at', 'closes_at', 'closed'].
     */
    public function rooms(): Collection
    {
        $rooms = collect([$this->officeRoom()])->merge($this->recipientRooms());
        $now   = Carbon::now();

        $office = $rooms->where('kind', static::KIND_OFFICE);
        $open   = $rooms->where('kind', static::KIND_RECIPIENT)->where('closed', false)
            ->sortByDesc(fn ($room) => $this->lastActivity($room['channel'])?->getTimestamp() ?? 0);
        $closed = $rooms->where('kind', static::KIND_RECIPIENT)->where('closed', true)
            ->sortByDesc(fn ($room) => $room['closes_at']?->getTimestamp() ?? 0);

        return $office->merge($open)->merge($closed)->values()->filter(fn ($room) => !static::isHidden($room['done_at'], $now))->values();
    }

    /**
     * One of the driver's rooms by its id (chat channel public id), else null: another driver's
     * room, a room of an order no longer assigned to the driver, and a hidden room alike.
     */
    public function room(string $id): ?array
    {
        $channel = ChatChannel::where('company_uuid', $this->driver->company_uuid)
            ->where('public_id', $id)
            ->where('meta->driver_uuid', $this->driver->uuid)
            ->first();
        if (!$channel) {
            return null;
        }

        $kind = data_get($channel->meta, 'driver_chat');
        if ($kind === static::KIND_OFFICE) {
            return $this->officeContext($channel);
        }
        if ($kind !== static::KIND_RECIPIENT) {
            return null;
        }

        $order = $this->ownOrders()->firstWhere('uuid', data_get($channel->meta, 'order_uuid'));
        if (!$order) {
            return null;
        }

        $stop = $this->recipientStops($order)->first(fn ($stop) => $stop['place']->uuid === data_get($channel->meta, 'stop_place_uuid'));
        if (!$stop) {
            return null;
        }

        $room = $this->recipientContext($channel, $order, $stop);

        return static::isHidden($room['done_at'], Carbon::now()) ? null : $room;
    }

    public function officeRoom(): array
    {
        $channel = ChatChannel::where('company_uuid', $this->driver->company_uuid)
            ->where('meta->driver_chat', static::KIND_OFFICE)
            ->where('meta->driver_uuid', $this->driver->uuid)
            ->first();

        if (!$channel) {
            $channel = $this->asDriver(fn () => $this->createChannel('แชทคนขับ: ' . $this->driverName(), [
                'driver_chat' => static::KIND_OFFICE,
                'driver_uuid' => $this->driver->uuid,
            ]));
        }

        $this->syncOfficeParticipants($channel);

        return $this->officeContext($channel);
    }

    /**
     * The recipient rooms of the driver's orders (open ones, and finished ones from the last days),
     * opened on first sight; new job events are posted into the open ones.
     */
    public function recipientRooms(): Collection
    {
        $orders = $this->ownOrders()->filter(fn (Order $order) => static::isDispatched($order));
        if ($orders->isEmpty()) {
            return collect();
        }

        $existing = ChatChannel::where('company_uuid', $this->driver->company_uuid)
            ->where('meta->driver_chat', static::KIND_RECIPIENT)
            ->where('meta->driver_uuid', $this->driver->uuid)
            ->whereIn('meta->order_uuid', $orders->pluck('uuid')->all())
            ->get()
            ->keyBy(fn (ChatChannel $channel) => data_get($channel->meta, 'order_uuid') . '|' . data_get($channel->meta, 'stop_place_uuid'));

        return $orders->flatMap(fn (Order $order) => $this->recipientRoomsFor($order, $existing))->values();
    }

    /**
     * The recipient rooms of one of the driver's orders, opened on first sight (the console and the
     * tracking SMS use it for a single order).
     */
    public function recipientRoomsFor(Order $order, ?Collection $existing = null): Collection
    {
        if (!static::isDispatched($order) || $order->driver_assigned_uuid !== $this->driver->uuid) {
            return collect();
        }
        $existing ??= ChatChannel::where('company_uuid', $this->driver->company_uuid)
            ->where('meta->driver_chat', static::KIND_RECIPIENT)
            ->where('meta->driver_uuid', $this->driver->uuid)
            ->where('meta->order_uuid', $order->uuid)
            ->get()
            ->keyBy(fn (ChatChannel $channel) => data_get($channel->meta, 'order_uuid') . '|' . data_get($channel->meta, 'stop_place_uuid'));

        $rooms = collect();
        foreach ($this->recipientStops($order) as $stop) {
            $channel = $existing->get($order->uuid . '|' . $stop['place']->uuid);
            $created = false;
            if (!$channel) {
                $doneAt = $this->stopDoneAt($order, $stop);
                if (static::isHidden($doneAt, Carbon::now())) {
                    continue;
                }
                $channel = $this->asDriver(fn () => $this->createChannel(static::recipientName($stop) ?? $stop['place']->name ?? 'ผู้รับ', [
                    'driver_chat'     => static::KIND_RECIPIENT,
                    'driver_uuid'     => $this->driver->uuid,
                    'order_uuid'      => $order->uuid,
                    'stop_place_uuid' => $stop['place']->uuid,
                ]));
                $created = true;
            }

            $room = $this->recipientContext($channel, $order, $stop);
            if ($created || !$room['closed']) {
                $this->syncJobEvents($room);
            }
            $rooms->push($room);
        }

        return $rooms;
    }

    /** Posts new job events into an open recipient room (the tracking page polls without the app). */
    public function syncRoomEvents(array $room): void
    {
        if ($room['kind'] === static::KIND_RECIPIENT) {
            $this->syncJobEvents($room);
        }
    }

    /**
     * The room as the app lists it.
     */
    public function presentRoom(array $room): array
    {
        $channel = $room['channel'];
        $last    = $this->messageQuery($channel)->orderByDesc('id')->first();
        $base    = [
            'id'           => $channel->public_id,
            'kind'         => $room['kind'],
            'title'        => null,
            'subtitle'     => null,
            'order_id'     => null,
            'tracking'     => null,
            'stop_id'      => null,
            'stop_number'  => null,
            'place_name'   => null,
            'phone'        => null,
            'closed'       => $room['closed'],
            'closes_at'    => $room['closes_at']?->toIso8601String(),
            'unread'       => $this->unreadCount($channel),
            'last_message' => $last ? $this->presentMessage($last) : null,
        ];

        if ($room['kind'] === static::KIND_OFFICE) {
            return array_merge($base, [
                'title'    => data_get($this->driver, 'company.name') ?: 'สำนักงาน',
                'subtitle' => 'ฝ่ายประสานงาน',
            ]);
        }

        $order = $room['order'];
        $stop  = $room['stop'];
        $place = $stop['place'];

        return array_merge($base, [
            'title'       => static::recipientName($stop) ?? $place->name ?? 'ผู้รับ',
            'subtitle'    => $place->street1 ?: $place->address ?? null,
            'order_id'    => $order->public_id,
            'tracking'    => $order->trackingNumber?->tracking_number,
            'stop_id'     => $place->public_id,
            'stop_number' => $stop['sequence'],
            'place_name'  => $place->name,
            'phone'       => static::recipientPhone($stop),
        ]);
    }

    // -----------------------------------------------------------------------------------------
    // Messages
    // -----------------------------------------------------------------------------------------

    /**
     * Messages oldest first: newer than `after`, older than `before`, else the latest; at most
     * `limit`. Null when `after`/`before` names no message of the room.
     */
    public function messages(array $room, ?string $after, ?string $before, int $limit): ?Collection
    {
        $channel = $room['channel'];
        if ($room['kind'] === static::KIND_RECIPIENT && !$room['closed']) {
            $this->syncJobEvents($room);
        }

        $query = $this->messageQuery($channel)->with(['attachments.file']);
        if ($after !== null) {
            $anchor = $this->messageId($channel, $after);
            if ($anchor === null) {
                return null;
            }

            return $query->where('id', '>', $anchor)->orderBy('id')->limit($limit)->get()->map(fn ($message) => $this->presentMessage($message))->values();
        }

        if ($before !== null) {
            $anchor = $this->messageId($channel, $before);
            if ($anchor === null) {
                return null;
            }
            $query->where('id', '<', $anchor);
        }

        return $query->orderByDesc('id')->limit($limit)->get()->reverse()->map(fn ($message) => $this->presentMessage($message))->values();
    }

    /**
     * Sends the driver's message (input already checked by messageInput). Office messages notify
     * the office (the console's chat tray updates over the socket).
     */
    public function send(array $room, array $input): ChatMessage
    {
        $channel = $room['channel'];
        $sender  = $this->driverParticipant($channel);
        $disk    = config('filesystems.default');
        $bucket  = config("filesystems.disks.{$disk}.bucket", config('filesystems.disks.s3.bucket'));
        // a photo is tied to a stop (the console captions it): the room's stop, else the stop the driver is heading to
        $stopMeta = $input['type'] === 'photo' ? $this->photoStopMeta($room) : null;

        $message = DB::transaction(function () use ($channel, $sender, $input, $disk, $bucket, $stopMeta) {
            $meta    = ['type' => $input['type']];
            if ($stopMeta) {
                $meta['stop'] = $stopMeta;
            }
            $content = $input['text'] ?? '';
            if ($input['type'] === 'location') {
                $meta['location'] = ['lat' => $input['lat'], 'lng' => $input['lng']];
                $content          = 'ตำแหน่งของคนขับ: ' . static::mapsLink($input['lat'], $input['lng']);
            }

            $message = ChatMessage::create([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'sender_uuid'       => $sender->uuid,
                'content'           => $content,
                'meta'              => $meta,
            ]);

            if ($input['type'] === 'photo') {
                $path = "uploads/{$channel->company_uuid}/chats/{$channel->public_id}/{$message->public_id}.jpg";
                Storage::disk($disk)->put($path, $input['photo']);
                $file = File::create([
                    'company_uuid'      => $channel->company_uuid,
                    'uploader_uuid'     => $this->driver->user_uuid,
                    'name'              => basename($path),
                    'original_filename' => basename($path),
                    'extension'         => 'jpg',
                    'content_type'      => 'image/jpeg',
                    'path'              => $path,
                    'bucket'            => $bucket,
                    'type'              => 'chat_attachment',
                    'file_size'         => strlen($input['photo']),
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

        $this->notify($room, $message);

        return $message->refresh()->load(['attachments.file']);
    }

    /**
     * Starts sharing the driver's live position in the room, replacing an active share. `until` is
     * minutes (15/30/60) or "arrival": until the room's stop (or, in the office room, the stop
     * the driver is heading to) is done. Returns [message, null] or [null, error key].
     */
    public function startLive(array $room, int|string $until): array
    {
        $location = static::pointOf($this->driver->location);
        if (!$location) {
            return [null, 'live_no_gps'];
        }

        $untilStop = null;
        if ($until === 'arrival') {
            $untilStop = $room['kind'] === static::KIND_RECIPIENT ? $room['stop'] : $this->headingStop();
            if (!$untilStop) {
                return [null, 'live_no_stop'];
            }
            if ($this->stopDoneAt($untilStop['order'] ?? $room['order'], $untilStop)) {
                return [null, 'live_stop_done'];
            }
        }

        $this->stopLive($room);

        $channel = $room['channel'];
        $now     = Carbon::now();
        $live    = [
            'until'           => $until,
            'started_at'      => $now->toIso8601String(),
            'expires_at'      => is_int($until) ? $now->copy()->addMinutes($until)->toIso8601String() : null,
            'until_stop'      => $untilStop ? $untilStop['place']->public_id : null,
            'until_stop_tn'   => $untilStop['tracking_number_uuid'] ?? null,
            'until_stop_order' => $untilStop ? ($untilStop['order'] ?? $room['order'])?->uuid : null,
            'stopped_at'      => null,
            'last_location'   => $location,
            'viewers'         => [],
        ];

        $message = ChatMessage::create([
            'company_uuid'      => $channel->company_uuid,
            'chat_channel_uuid' => $channel->uuid,
            'sender_uuid'       => $this->driverParticipant($channel)->uuid,
            'content'           => 'คนขับกำลังแชร์ตำแหน่งสด: ' . static::mapsLink($location['lat'], $location['lng']),
            'meta'              => ['type' => 'live_location', 'live' => $live],
        ]);
        $this->notify($room, $message);

        return [$message->refresh(), null];
    }

    /**
     * Ends the driver's active live share in the room. Returns that message, else the latest live
     * share of the room (already ended), else null.
     */
    public function stopLive(array $room): ?ChatMessage
    {
        $channel = $room['channel'];
        $latest  = null;
        $shares  = $this->messageQuery($channel)
            ->where('meta->type', 'live_location')
            ->whereNull('meta->live->stopped_at')
            ->orderByDesc('id')
            ->get();

        foreach ($shares as $message) {
            $live = (array) data_get($message->meta, 'live', []);
            // a share that ran out keeps the position it last showed
            $live['last_location'] = $this->liveIsActive($live) ? (static::pointOf($this->driver->location) ?? ($live['last_location'] ?? null)) : ($live['last_location'] ?? null);
            $live['stopped_at']    = Carbon::now()->toIso8601String();
            $message->meta         = array_merge((array) $message->meta, ['live' => $live]);
            $message->save();
            $latest ??= $message;
        }

        return $latest ?? $this->messageQuery($channel)->where('meta->type', 'live_location')->orderByDesc('id')->first();
    }

    /**
     * Marks the other side's messages up to `lastId` read by the driver. False when the id is not a
     * message of the room.
     */
    public function markRead(array $room, string $lastId): bool
    {
        $channel = $room['channel'];
        $anchor  = $this->messageId($channel, $lastId);
        if ($anchor === null) {
            return false;
        }

        $participant = $this->driverParticipant($channel);
        $unread      = $this->unreadQuery($channel, $participant)->where('id', '<=', $anchor)->pluck('uuid');
        $now         = Carbon::now();
        $rows        = $unread->map(fn ($uuid) => [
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

    public function unreadCount(ChatChannel $channel): int
    {
        $participant = $this->driverParticipant($channel);

        return $this->unreadQuery($channel, $participant)->count();
    }

    /**
     * A message as the app reads it.
     */
    public function presentMessage(ChatMessage $message): array
    {
        $driverUser = $this->driver->user_uuid;
        $meta       = (array) ($message->meta ?? []);
        $type       = static::messageType($message);
        $senderUser = data_get($message, 'sender.user_uuid');
        $fromMe     = $type !== 'system' && $senderUser !== null && $senderUser === $driverUser;
        $receipts   = collect($message->relationLoaded('receipts') ? $message->getRelation('receipts') : $message->receipts()->get());

        $readAt = $fromMe
            ? $receipts->filter(fn ($receipt) => data_get($receipt, 'participant.user_uuid') !== $driverUser)->min('read_at')
            : $receipts->first(fn ($receipt) => data_get($receipt, 'participant.user_uuid') === $driverUser)?->read_at;

        $photo = null;
        if ($type === 'photo') {
            $attachments = $message->relationLoaded('attachments') ? $message->getRelation('attachments') : $message->attachments()->with('file')->get();
            $photo       = data_get(collect($attachments)->first(), 'file.url');
        }

        // a location's stored text is the map link for the console; the app draws the map itself
        $text = in_array($type, ['location', 'live_location'], true) || trim((string) $message->content) === '' ? null : (string) $message->content;

        $body = [
            'id'          => $message->public_id,
            'type'        => $type,
            'text'        => $text,
            'photo_url'   => $photo,
            'location'    => null,
            'live'        => null,
            'from_me'     => $fromMe,
            'sender_name' => $type === 'system' ? 'ระบบ' : ($fromMe ? $this->driverName() : (data_get($message, 'sender.user.name') ?: 'สำนักงาน')),
            'created_at'  => $message->created_at?->toIso8601String(),
            'read_at'     => $readAt ? Carbon::parse($readAt)->toIso8601String() : null,
        ];

        if ($type === 'location') {
            $body['location'] = static::locationOf($meta['location'] ?? null);
        }

        if ($type === 'live_location') {
            $live           = (array) ($meta['live'] ?? []);
            $active         = $this->liveIsActive($live);
            $body['live']   = [
                'active'     => $active,
                'expires_at' => $live['expires_at'] ?? null,
                'until_stop' => $live['until_stop'] ?? null,
                'viewers'    => static::viewerCount($live['viewers'] ?? []),
            ];
            $body['location'] = $active ? (static::pointOf($this->driver->location) ?? static::locationOf($live['last_location'] ?? null)) : static::locationOf($live['last_location'] ?? null);
        }

        return $body;
    }

    // -----------------------------------------------------------------------------------------
    // Input
    // -----------------------------------------------------------------------------------------

    /**
     * The checked message: [input, null, []] or [[], error key, replacements]. Input: type, text
     * (trimmed, may be null for a photo), photo (JPEG bytes), lat/lng.
     */
    public static function messageInput(array $raw): array
    {
        $fail = fn (string $key, array $replace = []) => [[], $key, $replace];
        $type = $raw['type'] ?? 'text';
        if (!is_string($type) || !in_array($type, ['text', 'photo', 'location'], true)) {
            return $fail('chat_type_unknown');
        }

        $text = isset($raw['text']) && is_string($raw['text']) ? trim($raw['text']) : '';
        if (isset($raw['text']) && !is_string($raw['text'])) {
            return $fail('chat_text_required');
        }
        if (mb_strlen($text) > static::MAX_TEXT) {
            return $fail('chat_text_too_long', ['max' => static::MAX_TEXT]);
        }

        if ($type === 'text') {
            return $text === '' ? $fail('chat_text_required') : [['type' => 'text', 'text' => $text], null, []];
        }

        if ($type === 'photo') {
            $photo = $raw['photo'] ?? null;
            $bytes = is_string($photo) ? static::jpegBytes($photo) : null;
            if ($bytes === null) {
                return $fail('chat_photo_invalid');
            }
            if (strlen($bytes) > static::MAX_PHOTO_MB * 1024 * 1024) {
                return $fail('chat_photo_too_large', ['max' => static::MAX_PHOTO_MB]);
            }

            return [['type' => 'photo', 'text' => $text === '' ? null : $text, 'photo' => $bytes], null, []];
        }

        $lat = $raw['lat'] ?? $raw['latitude'] ?? null;
        $lng = $raw['lng'] ?? $raw['longitude'] ?? null;
        if (!static::validPoint($lat, $lng)) {
            return $fail('bad_location');
        }

        return [['type' => 'location', 'text' => null, 'lat' => (float) $lat, 'lng' => (float) $lng], null, []];
    }

    /**
     * `until` of a live share: 15/30/60 (minutes, number or numeric string) or "arrival"; else null.
     */
    public static function liveUntil(mixed $until): int|string|null
    {
        if ($until === 'arrival') {
            return 'arrival';
        }
        if ((is_int($until) || (is_string($until) && ctype_digit($until))) && in_array((int) $until, static::LIVE_MINUTES, true)) {
            return (int) $until;
        }

        return null;
    }

    /**
     * The bytes of a JPEG sent as a data URL (data:image/jpeg;base64,…) or bare Base64; else null.
     */
    public static function jpegBytes(string $photo): ?string
    {
        if (preg_match('#^data:([^;,]+);base64,#i', $photo, $match)) {
            if (!in_array(strtolower($match[1]), ['image/jpeg', 'image/jpg'], true)) {
                return null;
            }
            $photo = substr($photo, strlen($match[0]));
        }

        $bytes = base64_decode(preg_replace('/\s+/', '', $photo), true);

        return is_string($bytes) && str_starts_with($bytes, "\xFF\xD8\xFF") ? $bytes : null;
    }

    // -----------------------------------------------------------------------------------------
    // Rules (pure, tested)
    // -----------------------------------------------------------------------------------------

    /** The app's message type of a stored message (console messages have no meta type). */
    public static function messageType(ChatMessage $message): string
    {
        $meta = (array) ($message->meta ?? []);
        if (!empty($meta['system'])) {
            return 'system';
        }
        $type = $meta['type'] ?? null;
        if (is_string($type) && in_array($type, static::TYPES, true)) {
            return $type;
        }

        $attachments = $message->relationLoaded('attachments') ? $message->getRelation('attachments') : null;

        return $attachments && collect($attachments)->isNotEmpty() ? 'photo' : 'text';
    }

    /** A recipient room closes 24 h after its stop is done. */
    public static function closesAt(?Carbon $doneAt): ?Carbon
    {
        return $doneAt?->copy()->addHours(static::CLOSE_AFTER_HOURS);
    }

    public static function isHidden(?Carbon $doneAt, Carbon $now): bool
    {
        return $doneAt !== null && $doneAt->copy()->addDays(static::HIDE_AFTER_DAYS)->lte($now);
    }

    /**
     * The Thai system message for a job event as the recipient of `$stop` sees it, else null.
     * `$event`: ['code', 'complete', 'scope' => order|stop, 'role' => pickup|dropoff, 'sequence'].
     */
    public static function eventText(array $event, int $ownSequence): ?string
    {
        $code     = strtoupper((string) ($event['code'] ?? ''));
        $complete = (bool) ($event['complete'] ?? false);

        if (($event['scope'] ?? null) === 'order') {
            return match ($code) {
                'STARTED'  => 'คนขับเริ่มงานแล้ว',
                'CANCELED', 'CANCELLED' => 'งานนี้ถูกยกเลิก',
                default    => null,
            };
        }

        $failed = str_contains($code, 'FAIL');
        if (($event['role'] ?? null) === 'pickup') {
            if ($code === 'ARRIVED') {
                return 'คนขับถึงจุดรับของแล้ว';
            }

            return $complete || $code === 'PICKED_UP' ? 'คนขับรับของแล้ว กำลังออกเดินทาง' : null;
        }

        if ((int) ($event['sequence'] ?? 0) === $ownSequence) {
            return match (true) {
                $complete && $failed => 'ส่งของไม่สำเร็จ คนขับจะติดต่อกลับ',
                $complete            => 'ส่งของถึงคุณเรียบร้อยแล้ว',
                $code === 'ENROUTE'  => 'คนขับกำลังเดินทางมาที่จุดของคุณ',
                $code === 'ARRIVED'  => 'คนขับถึงจุดส่งของคุณแล้ว',
                default              => null,
            };
        }

        return $complete && !$failed ? 'ส่งจุดที่ ' . (int) $event['sequence'] . ' แล้ว' : null;
    }

    /** Whether a live share still runs: not stopped, not expired, its stop not done. */
    public function liveIsActive(array $live): bool
    {
        if (!empty($live['stopped_at'])) {
            return false;
        }
        if (!empty($live['expires_at']) && Carbon::parse($live['expires_at'])->lte(Carbon::now())) {
            return false;
        }
        if (!empty($live['until_stop_tn'])) {
            return !ServiceStopState::fromTrackingNumberUuid($live['until_stop_tn'])['complete'];
        }
        if (($live['until'] ?? null) === 'arrival' && !empty($live['until_stop_order'])) {
            // a pickup/drop-off endpoint without a tracking number of its own: until the order ends
            $order = Order::where('uuid', $live['until_stop_order'])->first();

            return $order && !in_array($order->status, static::FINISHED_STATUSES, true);
        }

        return true;
    }

    /** People watching a live share on the tracking page: viewer id => last seen (unix), within 60 s. */
    public static function viewerCount($viewers, ?int $now = null): int
    {
        $viewers = (array) $viewers;
        if (array_is_list($viewers)) {
            return 0;
        }
        $now ??= Carbon::now()->getTimestamp();

        return count(array_filter($viewers, fn ($seen) => is_numeric($seen) && $now - (int) $seen < 60));
    }

    public static function mapsLink(float $lat, float $lng): string
    {
        return 'https://www.google.com/maps/search/?api=1&query=' . round($lat, 6) . ',' . round($lng, 6);
    }

    public static function validPoint($latitude, $longitude): bool
    {
        if (!is_numeric($latitude) || !is_numeric($longitude)) {
            return false;
        }
        $latitude  = (float) $latitude;
        $longitude = (float) $longitude;

        return $latitude >= -90 && $latitude <= 90 && $longitude >= -180 && $longitude <= 180 && !($latitude == 0.0 && $longitude == 0.0);
    }

    /** {lat, lng} of a spatial point, else null (none, or 0,0). */
    public static function pointOf($point): ?array
    {
        if (!$point instanceof Point) {
            return null;
        }

        return static::validPoint($point->getLat(), $point->getLng()) ? ['lat' => $point->getLat(), 'lng' => $point->getLng()] : null;
    }

    public static function locationOf($value): ?array
    {
        $lat = data_get($value, 'lat');
        $lng = data_get($value, 'lng');

        return static::validPoint($lat, $lng) ? ['lat' => (float) $lat, 'lng' => (float) $lng] : null;
    }

    public static function recipientName(array $stop): ?string
    {
        $name = data_get($stop, 'recipient.name');

        return is_string($name) && trim($name) !== '' ? trim($name) : null;
    }

    public static function recipientPhone(array $stop): ?string
    {
        $phone = data_get($stop, 'recipient.phone');

        return is_string($phone) && trim($phone) !== '' ? trim($phone) : null;
    }

    public static function isDispatched(Order $order): bool
    {
        return (bool) $order->dispatched || $order->dispatched_at !== null || !in_array($order->status, ['created', 'pending'], true);
    }

    // -----------------------------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------------------------

    protected function officeContext(ChatChannel $channel): array
    {
        return ['channel' => $channel, 'kind' => static::KIND_OFFICE, 'order' => null, 'stop' => null, 'done_at' => null, 'closes_at' => null, 'closed' => false];
    }

    protected function recipientContext(ChatChannel $channel, Order $order, array $stop): array
    {
        $doneAt   = $this->stopDoneAt($order, $stop);
        $closesAt = static::closesAt($doneAt);

        return [
            'channel'   => $channel,
            'kind'      => static::KIND_RECIPIENT,
            'order'     => $order,
            'stop'      => $stop,
            'done_at'   => $doneAt,
            'closes_at' => $closesAt,
            'closed'    => $closesAt !== null && $closesAt->lte(Carbon::now()),
        ];
    }

    /**
     * The driver's orders that can have rooms: unfinished, or finished within the hide window.
     */
    protected function ownOrders(): Collection
    {
        return once(fn () => Order::where('company_uuid', $this->driver->company_uuid)
            ->where('driver_assigned_uuid', $this->driver->uuid)
            ->whereNotNull('payload_uuid')
            ->where(function ($query) {
                $query->whereNotIn('status', static::FINISHED_STATUSES)
                    ->orWhere('updated_at', '>=', Carbon::now()->subDays(static::HIDE_AFTER_DAYS + 1));
            })
            ->with(['trackingNumber', 'customer', 'payload'])
            ->orderByDesc('updated_at')
            ->orderByDesc('id')
            ->limit(static::MAX_ORDERS)
            ->get());
    }

    /**
     * The order's drop-off stops that have a recipient, each with `recipient` (name, phone) and `order`.
     */
    protected function recipientStops(Order $order): Collection
    {
        return $this->payloadServiceStops($order->payload)
            ->filter(fn (array $stop) => $stop['role'] === 'dropoff')
            ->map(function (array $stop) use ($order) {
                try {
                    $customer = $stop['waypoint'] ? $stop['waypoint']->customer : ($stop['type'] === 'dropoff' ? $order->customer : null);
                } catch (\Throwable $e) {
                    // a recipient whose stored type no longer resolves: no room for the stop
                    $customer = null;
                }
                $stop['recipient'] = $customer ? ['name' => $customer->name, 'phone' => $customer->phone] : null;
                $stop['order']     = $order;

                return $stop;
            })
            ->filter(fn (array $stop) => $stop['recipient'] !== null && (static::recipientName($stop) || static::recipientPhone($stop)))
            ->values();
    }

    /**
     * When the stop was done: its finishing status, else (the order finished without it) the
     * order's last status; null while it is still to do.
     */
    protected function stopDoneAt(?Order $order, array $stop): ?Carbon
    {
        $state = ServiceStopState::fromTrackingNumberUuid($stop['tracking_number_uuid'] ?? null);
        if ($state['completed_at']) {
            return Carbon::parse($state['completed_at']);
        }

        if ($order && in_array($order->status, static::FINISHED_STATUSES, true)) {
            $last = $order->tracking_number_uuid ? TrackingStatus::where('tracking_number_uuid', $order->tracking_number_uuid)->latest()->orderByDesc('id')->first() : null;

            return $last?->created_at ? Carbon::parse($last->created_at) : Carbon::parse($order->updated_at);
        }

        return null;
    }

    /** {id, number, name, order} of the stop a photo belongs to, or null (never fails the send). */
    protected function photoStopMeta(array $room): ?array
    {
        try {
            $stop = $room['kind'] === static::KIND_RECIPIENT ? $room['stop'] : $this->headingStop();
            if (!$stop || empty($stop['place'])) {
                return null;
            }
            $order = $stop['order'] ?? $room['order'] ?? null;

            return [
                'id'     => $stop['place']->public_id,
                'number' => $stop['sequence'] ?? null,
                'name'   => $stop['place']->name ?: $stop['place']->street1,
                'order'  => $order?->public_id,
            ];
        } catch (\Throwable $e) {
            report($e);

            return null;
        }
    }

    /** The stop the driver is heading to on their current order (office room "until arrival"). */
    protected function headingStop(): ?array
    {
        $order = $this->ownOrders()->first(fn (Order $order) => !in_array($order->status, static::FINISHED_STATUSES, true) && in_array($order->status, ['started', 'enroute', 'driver_enroute', 'arrived'], true))
            ?? $this->ownOrders()->first(fn (Order $order) => !in_array($order->status, static::FINISHED_STATUSES, true));
        if (!$order) {
            return null;
        }

        $stops   = $this->payloadServiceStops($order->payload);
        $current = $order->payload?->current_waypoint_uuid;
        $stop    = ($current ? $stops->first(fn ($stop) => $stop['place']->uuid === $current) : null)
            ?? $stops->first(fn ($stop) => !$this->stopDoneAt(null, $stop));
        if ($stop) {
            $stop['order'] = $order;
        }

        return $stop;
    }

    /**
     * Posts the job events since the last sync into a recipient room as system messages, at the
     * time they happened. The first sync starts at the order's latest dispatch.
     */
    protected function syncJobEvents(array $room): void
    {
        $channel = $room['channel'];
        $order   = $room['order'];
        $meta    = (array) ($channel->meta ?? []);
        $stops   = $this->payloadServiceStops($order->payload);

        $scopes = [];
        if ($order->tracking_number_uuid) {
            $scopes[$order->tracking_number_uuid] = ['scope' => 'order'];
        }
        foreach ($stops as $stop) {
            if (!empty($stop['tracking_number_uuid'])) {
                $scopes[$stop['tracking_number_uuid']] = ['scope' => 'stop', 'role' => $stop['role'], 'sequence' => $stop['sequence']];
            }
        }
        if (!$scopes) {
            return;
        }

        $since = $meta['last_status_id'] ?? null;
        if ($since === null) {
            $dispatch = $order->tracking_number_uuid
                ? TrackingStatus::where('tracking_number_uuid', $order->tracking_number_uuid)->where('code', 'DISPATCHED')->orderByDesc('id')->first()
                : null;
            $since = $dispatch ? $dispatch->id : 0;
        }

        $statuses = TrackingStatus::whereIn('tracking_number_uuid', array_keys($scopes))
            ->where('id', '>', $since)
            ->orderBy('id')
            ->limit(200)
            ->get();
        if ($statuses->isEmpty()) {
            if (!isset($meta['last_status_id'])) {
                $this->saveChannelMeta($channel, ['last_status_id' => (int) $since]);
            }

            return;
        }

        foreach ($statuses as $status) {
            $event = $scopes[$status->tracking_number_uuid] + ['code' => $status->code, 'complete' => (bool) $status->complete];
            $text  = static::eventText($event, (int) $room['stop']['sequence']);
            if ($text === null) {
                continue;
            }

            $message = new ChatMessage([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'sender_uuid'       => null,
                'content'           => $text,
                'meta'              => ['system' => true, 'kind' => 'job_event', 'type' => 'system', 'tracking_status_uuid' => $status->uuid, 'code' => $status->code],
            ]);
            $message->created_at = $status->created_at;
            $message->updated_at = $status->created_at;
            $message->save();
        }

        $this->saveChannelMeta($channel, ['last_status_id' => (int) $statuses->last()->id]);
    }

    protected function syncOfficeParticipants(ChatChannel $channel): void
    {
        $syncedAt = data_get($channel->meta, 'office_synced_at');
        if ($syncedAt && Carbon::parse($syncedAt)->gt(Carbon::now()->subMinutes(static::OFFICE_SYNC_MINUTES))) {
            return;
        }

        $this->asDriver(function () use ($channel) {
            $this->driverParticipant($channel);
            $office = User::whereHas('companyUsers', fn ($query) => $query->where('company_uuid', $this->driver->company_uuid))
                ->whereIn('type', static::OFFICE_USER_TYPES)
                ->where('uuid', '!=', $this->driver->user_uuid)
                ->pluck('uuid');
            foreach ($office as $userUuid) {
                ChatParticipant::firstOrCreate(
                    ['chat_channel_uuid' => $channel->uuid, 'user_uuid' => $userUuid],
                    ['company_uuid' => $channel->company_uuid, 'meta' => ['role' => 'office']]
                );
            }
        });

        $this->saveChannelMeta($channel, ['office_synced_at' => Carbon::now()->toIso8601String()]);
    }

    protected function createChannel(string $name, array $meta): ChatChannel
    {
        // Creating a channel makes its creator (the driver) a participant
        $channel = ChatChannel::create([
            'company_uuid'    => $this->driver->company_uuid,
            'created_by_uuid' => $this->driver->user_uuid,
            'name'            => Str::limit($name, 180, ''),
            'meta'            => $meta,
        ]);
        $this->driverParticipant($channel);

        return $channel;
    }

    protected function driverParticipant(ChatChannel $channel): ChatParticipant
    {
        $participant = ChatParticipant::where('chat_channel_uuid', $channel->uuid)->where('user_uuid', $this->driver->user_uuid)->first();
        if (!$participant) {
            $participant = $this->asDriver(fn () => ChatParticipant::create([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'user_uuid'         => $this->driver->user_uuid,
                'meta'              => ['role' => ChatParticipant::ROLE_DRIVER],
            ]));
        } elseif (data_get($participant->meta, 'role') !== ChatParticipant::ROLE_DRIVER) {
            $participant->meta = array_merge((array) ($participant->meta ?? []), ['role' => ChatParticipant::ROLE_DRIVER]);
            $participant->saveQuietly();
        }

        return $participant;
    }

    protected function messageQuery(ChatChannel $channel)
    {
        return ChatMessage::where('chat_channel_uuid', $channel->uuid);
    }

    /** Messages of the other side (not the driver's, not system) the driver has not read. */
    protected function unreadQuery(ChatChannel $channel, ChatParticipant $participant)
    {
        return $this->messageQuery($channel)
            ->whereNotNull('sender_uuid')
            ->where('sender_uuid', '!=', $participant->uuid)
            ->whereDoesntHave('receipts', fn ($query) => $query->where('participant_uuid', $participant->uuid));
    }

    protected function messageId(ChatChannel $channel, string $publicId): ?int
    {
        $id = $this->messageQuery($channel)->where(fn ($query) => $query->where('public_id', $publicId)->orWhere('uuid', $publicId))->value('id');

        return $id === null ? null : (int) $id;
    }

    protected function lastActivity(ChatChannel $channel): ?Carbon
    {
        $at = $this->messageQuery($channel)->max('created_at');

        return $at ? Carbon::parse($at) : ($channel->created_at ? Carbon::parse($channel->created_at) : null);
    }

    protected function notify(array $room, ChatMessage $message): void
    {
        if ($room['kind'] !== static::KIND_OFFICE) {
            return;
        }

        try {
            $message->notifyParticipants();
        } catch (\Throwable $e) {
            // the message is stored; a broadcast/push failure must not fail the send
            report($e);
        }
    }

    protected function saveChannelMeta(ChatChannel $channel, array $values): void
    {
        $channel->meta = array_merge((array) ($channel->meta ?? []), $values);
        $channel->saveQuietly();
    }

    protected function driverName(): string
    {
        return (string) (data_get($this->driver, 'user.name') ?: $this->driver->name ?: 'คนขับ');
    }

    /** Core's chat logs name the signed-in user as who added a participant: sign in as the driver. */
    protected function asDriver(callable $callback): mixed
    {
        $previous = session('user');
        session(['user' => $this->driver->user_uuid]);

        try {
            return $callback();
        } finally {
            session(['user' => $previous]);
        }
    }
}
