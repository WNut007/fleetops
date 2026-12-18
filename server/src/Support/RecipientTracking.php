<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Http\Controllers\DriverApp\v1\DriverAppController;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Proof;
use Fleetbase\FleetOps\Models\TrackingStatus;
use Fleetbase\Models\ChatAttachment;
use Fleetbase\Models\ChatChannel;
use Fleetbase\Models\ChatMessage;
use Fleetbase\Models\ChatParticipant;
use Fleetbase\Models\ChatReceipt;
use Fleetbase\Models\File;
use Fleetbase\Models\Setting;
use Fleetbase\Services\SmsService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * The recipient's side of a stop (mobile request 9): a link with an unguessable token tied to one
 * recipient room of request 8, the public tracking page's data, the recipient's chat, and the SMS
 * that carries the link when the job starts.
 *
 * Token rules: 32 random letters/digits kept in the room's meta (`track_token`). It works until 7
 * days after the stop is done (when the room is hidden from the driver too), and only while the
 * order is still the room driver's. A new link is made only when the old one expired.
 *
 * Privacy: the page sees this stop only — its place, its proofs, its room. The driver's position
 * shows only while the driver shares live location in this room; the driver's phone is never sent
 * as text (only as a tel: link, and only when the company allows calling).
 */
class RecipientTracking
{
    use ResolvesOrderServiceStops;

    public const TOKEN_LENGTH     = 32;
    public const MAX_TEXT         = 1000;
    public const MAX_PHOTO_MB     = 10;
    public const PHOTO_MAX_SIDE   = 1600;
    public const VIEWER_WINDOW_S  = 60;
    public const SETTING_KEY      = 'fleet-ops.recipient-tracking';
    public const CITY_SPEED_KMH   = 25;
    public const TIMEZONE         = 'Asia/Bangkok';

    protected const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

    // -----------------------------------------------------------------------------------------
    // Tokens and links
    // -----------------------------------------------------------------------------------------

    /**
     * The room and its context for a token, else null (unknown, expired, or the order moved to
     * another driver). Context as DriverChat::room(), plus `driver`.
     */
    public static function resolve(string $token): ?array
    {
        if (!static::isTokenShaped($token)) {
            return null;
        }

        $channel = ChatChannel::where('meta->track_token', $token)->where('meta->driver_chat', DriverChat::KIND_RECIPIENT)->first();
        $driver  = $channel ? Driver::where('uuid', data_get($channel->meta, 'driver_uuid'))->with(['user', 'company', 'vehicle'])->first() : null;
        if (!$driver) {
            return null;
        }

        // DriverChat::room() refuses a room of an order no longer the driver's, and a hidden room
        // (7 days after the stop is done): the link's expiry
        $room = (new DriverChat($driver))->room($channel->public_id);

        return $room ? $room + ['driver' => $driver] : null;
    }

    public static function isTokenShaped(string $token): bool
    {
        return (bool) preg_match('/^[A-Za-z0-9]{22,64}$/', $token);
    }

    /** The room's link token, made on first use. */
    public static function token(ChatChannel $channel): string
    {
        $token = data_get($channel->meta, 'track_token');
        if (is_string($token) && static::isTokenShaped($token)) {
            return $token;
        }

        $token = Str::random(static::TOKEN_LENGTH);
        static::saveMeta($channel, ['track_token' => $token, 'track_token_at' => Carbon::now()->toIso8601String()]);

        return $token;
    }

    public static function link(string $token): string
    {
        $base = rtrim((string) (config('fleetops.recipient_tracking.base_url') ?: config('app.url')), '/');

        return $base . '/track/' . $token;
    }

    /** The link stops working 7 days after the stop is done (null while it is still to do). */
    public static function expiresAt(?Carbon $doneAt): ?Carbon
    {
        return $doneAt?->copy()->addDays(DriverChat::HIDE_AFTER_DAYS);
    }

    // -----------------------------------------------------------------------------------------
    // SMS
    // -----------------------------------------------------------------------------------------

    public static function smsText(?string $tracking, string $link): string
    {
        return 'ShipCode: พัสดุ ' . ($tracking ?: '-') . ' กำลังจัดส่ง ติดตามและแชทกับคนขับ: ' . $link;
    }

    /**
     * Sends each recipient stop of the order its link (the job started). Once per room and link:
     * a stop that already got this link is skipped unless `$force` (the console's "Resend SMS").
     * Returns one row per stop: [stop_id, status], status = sent|logged|skipped|no_phone|failed.
     */
    public static function sendLinks(Order $order, ?string $onlyStopId = null, bool $force = false): array
    {
        $driver = $order->driver_assigned_uuid ? Driver::where('uuid', $order->driver_assigned_uuid)->with(['user', 'company'])->first() : null;
        if (!$driver) {
            return [];
        }

        $chat    = new DriverChat($driver);
        $results = [];
        foreach ($chat->recipientRoomsFor($order) as $room) {
            $stopId = $room['stop']['place']->public_id;
            if ($onlyStopId !== null && $stopId !== $onlyStopId) {
                continue;
            }
            $results[] = ['stop_id' => $stopId, 'status' => static::sendLink($room, $force)];
        }

        return $results;
    }

    public static function sendLink(array $room, bool $force = false): string
    {
        $channel = $room['channel'];
        $token   = static::token($channel);
        if (!$force && data_get($channel->meta, 'sms.token') === $token) {
            return 'skipped';
        }

        $phone = DriverChat::recipientPhone($room['stop']);
        $order = $room['order'];
        if (!$phone) {
            static::saveMeta($channel, ['sms' => ['token' => $token, 'status' => 'no_phone', 'at' => Carbon::now()->toIso8601String()]]);

            return 'no_phone';
        }

        $text   = static::smsText($order->trackingNumber?->tracking_number, static::link($token));
        $status = 'sent';
        if (!static::smsConfigured()) {
            // no provider: say what would go out, without the phone number
            Log::warning('Recipient tracking SMS would send (no SMS provider configured)', [
                'order' => $order->public_id, 'stop' => $room['stop']['place']->public_id, 'link' => static::link($token),
            ]);
            $status = 'logged';
        } else {
            try {
                SmsService::sendSms($phone, $text, ['purpose' => 'recipient_tracking', 'company_uuid' => $order->company_uuid, 'source' => 'fleetops']);
            } catch (\Throwable $e) {
                Log::warning('Recipient tracking SMS failed', ['order' => $order->public_id, 'stop' => $room['stop']['place']->public_id, 'error' => static::maskNumbers($e->getMessage())]);
                $status = 'failed';
            }
        }

        static::saveMeta($channel, ['sms' => ['token' => $token, 'status' => $status, 'at' => Carbon::now()->toIso8601String()]]);

        return $status;
    }

    /** A provider's error can quote the number it was sent to: keep phone numbers out of the log. */
    public static function maskNumbers(string $text): string
    {
        return preg_replace('/\+?\d[\d\s\-]{5,}\d/', '<number>', $text);
    }

    /** Whether the configured default SMS provider has its credentials. */
    public static function smsConfigured(): bool
    {
        $provider = (string) config('sms.default_provider', 'twilio');

        return match ($provider) {
            'twilio'      => filled(config('twilio.twilio.connections.twilio.sid')) && filled(config('twilio.twilio.connections.twilio.token')),
            'vonage'      => (bool) config('sms.providers.vonage.enabled') && filled(config('sms.providers.vonage.api_key')),
            'messagebird' => (bool) config('sms.providers.messagebird.enabled') && filled(config('sms.providers.messagebird.access_key')),
            'aws_sns'     => (bool) config('sms.providers.aws_sns.enabled') && filled(config('sms.providers.aws_sns.key')),
            default       => false,
        };
    }

    // -----------------------------------------------------------------------------------------
    // The page's data
    // -----------------------------------------------------------------------------------------

    /**
     * What the public page shows for the stop. `$viewer` (a random id the page keeps) is counted as
     * watching an active live share.
     */
    public static function state(array $room, ?string $viewer = null): array
    {
        $order   = $room['order'];
        $stop    = $room['stop'];
        $place   = $stop['place'];
        $driver  = $room['driver'];
        $company = $driver->company;
        $chat    = new DriverChat($driver);

        $events    = static::events($order, $stop);
        $installs  = Installations::appliesTo($order->orderConfig) && Installations::jobForStop($order, $stop) !== null;
        $timeline  = static::timeline($events, (int) $stop['sequence'], $installs);
        $delivered = collect($timeline)->firstWhere('key', 'delivered');
        $location  = DriverChat::pointOf($place->location);

        $live = static::activeLive($room, $chat);
        if ($live && $viewer && preg_match('/^[A-Za-z0-9_-]{8,64}$/', $viewer)) {
            static::countViewer($live['message'], $viewer);
        }

        $vehicle = $driver->vehicle;
        $allowCall = static::allowCall($order->company_uuid);
        $phone   = $allowCall ? ($driver->phone ?: data_get($driver, 'user.phone')) : null;

        return [
            'company'   => ['name' => $company?->name],
            'tracking'  => $order->trackingNumber?->tracking_number,
            'stop'      => [
                'id'       => $place->public_id,
                'number'   => $stop['sequence'],
                'name'     => $place->name,
                'address'  => static::address($place),
                'location' => $location,
            ],
            'recipient' => ['first_name' => static::firstName(DriverChat::recipientName($stop))],
            'driver'    => [
                'first_name' => static::firstName(data_get($driver, 'user.name') ?: $driver->name),
                'plate'      => $vehicle?->plate_number,
                'call'       => $phone ? 'tel:' . preg_replace('/[^0-9+]/', '', (string) $phone) : null,
            ],
            'status'    => static::status($timeline, $order),
            'timeline'  => $timeline,
            // the goods are installed here too: never who does it, or what it costs
            'installation' => $installs,
            'delivered'    => $delivered && $delivered['at'] ? ['at' => $delivered['at'], 'at_text' => $delivered['at_text'], 'proofs' => static::proofs($order, $stop)] : null,
            'live'         => $live ? [
                'active'     => true,
                'location'   => $live['location'],
                'expires_at' => $live['expires_at'],
                'eta'        => static::eta($live['location'], $location),
            ] : null,
            'chat'      => [
                'room_id'   => $room['channel']->public_id,
                'closed'    => $room['closed'],
                'closes_at' => $room['closes_at']?->toIso8601String(),
            ],
            'link_expires_at' => static::expiresAt($room['done_at'])?->toIso8601String(),
        ];
    }

    /**
     * Statuses since the order's latest dispatch, as events: [code, complete, at, scope, role, sequence].
     */
    public static function events(Order $order, array $stop): Collection
    {
        $scopes = [];
        if ($order->tracking_number_uuid) {
            $scopes[$order->tracking_number_uuid] = ['scope' => 'order'];
        }
        foreach ((new static())->payloadServiceStops($order->payload) as $other) {
            if (!empty($other['tracking_number_uuid'])) {
                $scopes[$other['tracking_number_uuid']] = ['scope' => 'stop', 'role' => $other['role'], 'sequence' => $other['sequence']];
            }
        }
        if (!$scopes) {
            return collect();
        }

        $since = $order->tracking_number_uuid ? (int) TrackingStatus::where('tracking_number_uuid', $order->tracking_number_uuid)->where('code', 'DISPATCHED')->max('id') : 0;

        return TrackingStatus::whereIn('tracking_number_uuid', array_keys($scopes))
            ->where('id', '>', $since)
            ->orderBy('id')
            ->get()
            ->map(fn ($status) => $scopes[$status->tracking_number_uuid] + [
                'code'     => strtoupper((string) $status->code),
                'complete' => (bool) $status->complete,
                'at'       => $status->created_at ? Carbon::parse($status->created_at) : null,
            ]);
    }

    /**
     * The four steps the recipient follows, each with when it happened (first time) or null. A stop
     * with an installation has two more, and ends with the recipient's acceptance.
     */
    public static function timeline(Collection $events, int $ownSequence, bool $installation = false): array
    {
        $first = function (callable $match) use ($events) {
            $event = $events->first($match);

            return $event['at'] ?? null;
        };

        $own       = fn ($e) => ($e['scope'] ?? null) === 'stop' && (int) ($e['sequence'] ?? 0) === $ownSequence;
        $started   = $first(fn ($e) => ($e['scope'] ?? null) === 'order' && $e['code'] === 'STARTED');
        $picked    = $first(fn ($e) => ($e['role'] ?? null) === 'pickup' && ($e['complete'] || $e['code'] === 'PICKED_UP'));
        $onTheWay  = $first(fn ($e) => $own($e) && in_array($e['code'], ['ENROUTE', 'ARRIVED'], true));
        $delivered = $first(fn ($e) => $own($e) && $e['complete'] && !str_contains($e['code'], 'FAIL'));
        $failed    = $first(fn ($e) => $own($e) && $e['complete'] && str_contains($e['code'], 'FAIL'));

        $installing = fn (string $code) => $first(fn ($e) => $own($e) && $e['code'] === $code);

        $steps = [
            ['key' => 'started', 'label' => ['th' => 'คนขับเริ่มงาน', 'en' => 'Driver started'], 'at' => $started],
            ['key' => 'picked_up', 'label' => ['th' => 'รับของแล้ว', 'en' => 'Picked up'], 'at' => $picked],
            ['key' => 'on_the_way', 'label' => ['th' => 'กำลังมาส่งคุณ', 'en' => 'On the way to you'], 'at' => $onTheWay],
            ...($installation ? [
                ['key' => 'installing', 'label' => ['th' => 'กำลังติดตั้ง', 'en' => 'Installing'], 'at' => $installing('INSTALLING')],
                ['key' => 'installed', 'label' => ['th' => 'ติดตั้งเสร็จแล้ว', 'en' => 'Installed'], 'at' => $installing('INSTALLED')],
            ] : []),
            $failed && !$delivered
                ? ['key' => 'failed', 'label' => $installation ? ['th' => 'ติดตั้งไม่สำเร็จ', 'en' => 'Installation not completed'] : ['th' => 'ส่งไม่สำเร็จ', 'en' => 'Delivery failed'], 'at' => $failed]
                : ['key' => 'delivered', 'label' => $installation ? ['th' => 'ตรวจรับแล้ว', 'en' => 'Accepted'] : ['th' => 'ส่งแล้ว', 'en' => 'Delivered'], 'at' => $delivered],
        ];

        return array_map(fn ($step) => array_merge($step, [
            'at'      => $step['at']?->toIso8601String(),
            'done'    => $step['at'] !== null,
            'at_text' => $step['at'] ? ['th' => static::formatTime($step['at'], 'th'), 'en' => static::formatTime($step['at'], 'en')] : null,
        ]), $steps);
    }

    public static function status(array $timeline, Order $order): string
    {
        if ($order->status === 'canceled') {
            return 'canceled';
        }
        $done = array_values(array_filter($timeline, fn ($step) => $step['done']));

        return $done ? end($done)['key'] : 'waiting';
    }

    /** "7 ธ.ค. 2026 14:05" / "7 Dec 2026 14:05", Bangkok time, 24 h, Christian year. */
    public static function formatTime(Carbon $at, string $lang = 'th'): string
    {
        $local = $at->copy()->setTimezone(static::TIMEZONE);
        $month = $lang === 'th' ? static::TH_MONTHS[$local->month - 1] : $local->format('M');

        return $local->day . ' ' . $month . ' ' . $local->year . ' ' . $local->format('H:i');
    }

    /** Straight-line ETA at city speed, labelled as an estimate on the page. */
    public static function eta(?array $from, ?array $to): ?array
    {
        if (!$from || !$to) {
            return null;
        }
        $meters  = static::distanceMeters($from, $to);
        $minutes = max(1, (int) ceil($meters / 1000 / static::CITY_SPEED_KMH * 60));

        return ['distance_m' => (int) round($meters), 'minutes' => $minutes, 'estimate' => true];
    }

    public static function distanceMeters(array $a, array $b): float
    {
        $rad = fn ($v) => $v * M_PI / 180;
        $dLat = $rad($b['lat'] - $a['lat']);
        $dLng = $rad($b['lng'] - $a['lng']);
        $h    = sin($dLat / 2) ** 2 + cos($rad($a['lat'])) * cos($rad($b['lat'])) * sin($dLng / 2) ** 2;

        return 2 * 6371000 * asin(min(1, sqrt($h)));
    }

    /** First word of a name, without a Thai title. */
    public static function firstName(?string $name): ?string
    {
        $name = trim(preg_replace('/^(คุณ|นาย|นางสาว|นาง|Mr\.?|Mrs\.?|Ms\.?)\s*/u', '', (string) $name));
        if ($name === '') {
            return null;
        }

        return preg_split('/\s+/u', $name)[0];
    }

    public static function allowCall(?string $companyUuid): bool
    {
        if (!$companyUuid) {
            return false;
        }
        $value = Setting::lookupForCompany($companyUuid, static::SETTING_KEY, []);

        return (bool) data_get($value, 'allow_call', false);
    }

    // -----------------------------------------------------------------------------------------
    // The recipient's chat
    // -----------------------------------------------------------------------------------------

    /**
     * Messages for the page, oldest first (after an id, or the latest 50). The driver's messages
     * shown are marked read by the recipient.
     */
    public static function messages(array $room, ?string $after = null, int $limit = 50): ?Collection
    {
        $channel = $room['channel'];
        if (!$room['closed']) {
            // the job's events reach the room even when the driver's app is not polling
            (new DriverChat($room['driver']))->syncRoomEvents($room);
        }

        $query = ChatMessage::where('chat_channel_uuid', $channel->uuid)->with(['attachments.file']);
        if ($after !== null) {
            $anchor = ChatMessage::where('chat_channel_uuid', $channel->uuid)->where('public_id', $after)->value('id');
            if ($anchor === null) {
                return null;
            }
            $messages = $query->where('id', '>', $anchor)->orderBy('id')->limit($limit)->get();
        } else {
            $messages = $query->orderByDesc('id')->limit($limit)->get()->reverse()->values();
        }

        $recipient = static::recipientParticipant($room);
        static::markRead($channel, $recipient, $messages);

        return $messages->map(fn (ChatMessage $message) => static::presentMessage($message, $room, $recipient))->values();
    }

    public static function presentMessage(ChatMessage $message, array $room, ?ChatParticipant $recipient): array
    {
        $type   = DriverChat::messageType($message);
        $meta   = (array) ($message->meta ?? []);
        $fromMe = $recipient && $message->sender_uuid === $recipient->uuid;
        $driverUser = $room['driver']->user_uuid;

        $receipts = collect($message->relationLoaded('receipts') ? $message->getRelation('receipts') : $message->receipts()->get());
        $readAt   = $fromMe ? $receipts->filter(fn ($r) => data_get($r, 'participant.user_uuid') === $driverUser)->min('read_at') : null;

        $body = [
            'id'          => $message->public_id,
            'type'        => $type,
            'text'        => in_array($type, ['location', 'live_location'], true) || trim((string) $message->content) === '' ? null : (string) $message->content,
            'photo_url'   => $type === 'photo' ? data_get(collect($message->attachments)->first(), 'file.url') : null,
            'location'    => $type === 'location' ? DriverChat::locationOf($meta['location'] ?? null) : null,
            'live'        => null,
            'from_me'     => $fromMe,
            'from'        => $type === 'system' ? 'system' : ($fromMe ? 'me' : 'driver'),
            'sender_name' => $type === 'system' ? 'ShipCode' : ($fromMe ? (static::firstName(DriverChat::recipientName($room['stop'])) ?: 'คุณ') : static::firstName(data_get($room['driver'], 'user.name') ?: $room['driver']->name)),
            'created_at'  => $message->created_at?->toIso8601String(),
            'time_text'   => $message->created_at ? ['th' => static::formatTime(Carbon::parse($message->created_at), 'th'), 'en' => static::formatTime(Carbon::parse($message->created_at), 'en')] : null,
            'read_at'     => $readAt ? Carbon::parse($readAt)->toIso8601String() : null,
        ];

        if ($type === 'live_location') {
            // no position here: the page's map shows it while the share is active
            $live         = (array) ($meta['live'] ?? []);
            $body['live'] = ['active' => (new DriverChat($room['driver']))->liveIsActive($live), 'expires_at' => $live['expires_at'] ?? null];
        }

        return $body;
    }

    /**
     * The recipient's message: [message, null] or [null, error key, replacements].
     */
    public static function send(array $room, array $raw): array
    {
        [$input, $error, $replace] = static::messageInput($raw);
        if ($error) {
            return [null, $error, $replace];
        }

        $recipient = static::recipientParticipant($room, true);
        if (!$recipient) {
            return [null, 'chat_no_recipient', []];
        }

        $channel = $room['channel'];
        $disk    = config('filesystems.default');
        $bucket  = config("filesystems.disks.{$disk}.bucket", config('filesystems.disks.s3.bucket'));

        $message = DB::transaction(function () use ($channel, $recipient, $input, $disk, $bucket) {
            $meta    = ['type' => $input['type'], 'source' => 'tracking_page'];
            $content = $input['text'] ?? '';
            if ($input['type'] === 'location') {
                $meta['location'] = ['lat' => $input['lat'], 'lng' => $input['lng']];
                $content          = 'ตำแหน่งของผู้รับ: ' . DriverChat::mapsLink($input['lat'], $input['lng']);
            }

            $message = ChatMessage::create([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'sender_uuid'       => $recipient->uuid,
                'content'           => $content,
                'meta'              => $meta,
            ]);

            if ($input['type'] === 'photo') {
                $path = "uploads/{$channel->company_uuid}/chats/{$channel->public_id}/{$message->public_id}.jpg";
                Storage::disk($disk)->put($path, $input['photo']);
                $file = File::create([
                    'company_uuid'      => $channel->company_uuid,
                    'uploader_uuid'     => $recipient->user_uuid,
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
                    'sender_uuid'       => $recipient->uuid,
                    'chat_message_uuid' => $message->uuid,
                    'file_uuid'         => $file->uuid,
                ]);
            }

            return $message;
        });

        try {
            // a push to the driver's phone (and the socket channel)
            $message->notifyParticipants();
        } catch (\Throwable $e) {
            report($e);
        }

        return [$message->refresh()->load(['attachments.file']), null, []];
    }

    /**
     * Checked page input. Text: control characters removed, at most 1000 characters. Photo: any
     * image the server can read (JPEG/PNG/WebP/GIF), re-encoded as a JPEG of at most 1600 px a side —
     * which also drops EXIF (GPS, camera). Location: lat/lng.
     */
    public static function messageInput(array $raw): array
    {
        $fail = fn (string $key, array $replace = []) => [[], $key, $replace];
        $type = $raw['type'] ?? 'text';
        if (!is_string($type) || !in_array($type, ['text', 'photo', 'location'], true)) {
            return $fail('chat_type_unknown');
        }
        if (isset($raw['text']) && !is_string($raw['text'])) {
            return $fail('chat_text_required');
        }
        $text = static::cleanText((string) ($raw['text'] ?? ''));
        if (mb_strlen($text) > static::MAX_TEXT) {
            return $fail('chat_text_too_long', ['max' => static::MAX_TEXT]);
        }

        if ($type === 'text') {
            return $text === '' ? $fail('chat_text_required') : [['type' => 'text', 'text' => $text], null, []];
        }

        if ($type === 'location') {
            $lat = $raw['lat'] ?? null;
            $lng = $raw['lng'] ?? null;

            return DriverChat::validPoint($lat, $lng)
                ? [['type' => 'location', 'text' => null, 'lat' => (float) $lat, 'lng' => (float) $lng], null, []]
                : $fail('bad_location');
        }

        $bytes = is_string($raw['photo'] ?? null) ? static::imageBytes($raw['photo']) : null;
        if ($bytes === null) {
            return $fail('chat_photo_invalid');
        }
        if (strlen($bytes) > static::MAX_PHOTO_MB * 1024 * 1024) {
            return $fail('chat_photo_too_large', ['max' => static::MAX_PHOTO_MB]);
        }
        $jpeg = static::reencode($bytes);
        if ($jpeg === null) {
            return $fail('chat_photo_invalid');
        }

        return [['type' => 'photo', 'text' => $text === '' ? null : $text, 'photo' => $jpeg], null, []];
    }

    public static function cleanText(string $text): string
    {
        // control characters out (keep new lines), and no more than two blank lines in a row
        $text = preg_replace('/[^\P{C}\n]+/u', '', $text) ?? '';

        return trim(preg_replace("/\n{3,}/", "\n\n", str_replace("\r", '', $text)));
    }

    /** The bytes of an image sent as a data URL (data:image/…;base64,…) or bare Base64; else null. */
    public static function imageBytes(string $photo): ?string
    {
        if (preg_match('#^data:([^;,]+);base64,#i', $photo, $match)) {
            if (!str_starts_with(strtolower($match[1]), 'image/')) {
                return null;
            }
            $photo = substr($photo, strlen($match[0]));
        }
        $bytes = base64_decode(preg_replace('/\s+/', '', $photo), true);

        return is_string($bytes) && $bytes !== '' ? $bytes : null;
    }

    /** A JPEG of at most PHOTO_MAX_SIDE px a side, re-encoded (no EXIF/GPS); null if not an image. */
    public static function reencode(string $bytes): ?string
    {
        if (!function_exists('imagecreatefromstring')) {
            return null;
        }
        $image = @imagecreatefromstring($bytes);
        if (!$image) {
            return null;
        }

        $width  = imagesx($image);
        $height = imagesy($image);
        $scale  = min(1, static::PHOTO_MAX_SIDE / max($width, $height));
        if ($scale < 1) {
            $resized = imagecreatetruecolor((int) round($width * $scale), (int) round($height * $scale));
            imagecopyresampled($resized, $image, 0, 0, 0, 0, imagesx($resized), imagesy($resized), $width, $height);
            imagedestroy($image);
            $image = $resized;
        }

        ob_start();
        imagejpeg($image, null, 82);
        imagedestroy($image);

        return ob_get_clean() ?: null;
    }

    // -----------------------------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------------------------

    /**
     * The recipient as a chat participant: the stop recipient's user (contacts have one). Made on
     * the first message when `$create`.
     */
    public static function recipientParticipant(array $room, bool $create = false): ?ChatParticipant
    {
        $channel = $room['channel'];
        $userUuid = static::recipientUserUuid($room);
        if (!$userUuid) {
            return null;
        }

        $participant = ChatParticipant::where('chat_channel_uuid', $channel->uuid)->where('user_uuid', $userUuid)->first();
        if ($participant || !$create) {
            return $participant;
        }

        $previous = session('user');
        session(['user' => $userUuid]);
        try {
            return ChatParticipant::create([
                'company_uuid'      => $channel->company_uuid,
                'chat_channel_uuid' => $channel->uuid,
                'user_uuid'         => $userUuid,
                'meta'              => ['role' => ChatParticipant::ROLE_CUSTOMER],
            ]);
        } finally {
            session(['user' => $previous]);
        }
    }

    protected static function recipientUserUuid(array $room): ?string
    {
        $stop = $room['stop'];
        try {
            $customer = $stop['waypoint'] ? $stop['waypoint']->customer : ($stop['type'] === 'dropoff' ? $room['order']->customer : null);
        } catch (\Throwable $e) {
            $customer = null;
        }

        return $customer?->user_uuid;
    }

    /** Marks the shown messages of the driver read by the recipient. */
    protected static function markRead(ChatChannel $channel, ?ChatParticipant $recipient, Collection $messages): void
    {
        if (!$recipient) {
            return;
        }
        $ids = $messages->filter(fn ($m) => $m->sender_uuid && $m->sender_uuid !== $recipient->uuid)->pluck('uuid');
        if ($ids->isEmpty()) {
            return;
        }
        $done = ChatReceipt::whereIn('chat_message_uuid', $ids)->where('participant_uuid', $recipient->uuid)->pluck('chat_message_uuid');
        $now  = Carbon::now();
        $rows = $ids->diff($done)->map(fn ($uuid) => [
            'uuid' => (string) Str::uuid(), 'company_uuid' => $channel->company_uuid, 'participant_uuid' => $recipient->uuid,
            'chat_message_uuid' => $uuid, 'read_at' => $now, 'created_at' => $now, 'updated_at' => $now,
        ])->values()->all();
        if ($rows) {
            ChatReceipt::insert($rows);
        }
    }

    /** The room's active live share: [message, location, expires_at], else null. */
    protected static function activeLive(array $room, DriverChat $chat): ?array
    {
        $message = ChatMessage::where('chat_channel_uuid', $room['channel']->uuid)
            ->where('meta->type', 'live_location')
            ->whereNull('meta->live->stopped_at')
            ->orderByDesc('id')
            ->first();
        if (!$message) {
            return null;
        }
        $live = (array) data_get($message->meta, 'live', []);
        if (!$chat->liveIsActive($live)) {
            return null;
        }
        $location = DriverChat::pointOf($room['driver']->location) ?? DriverChat::locationOf($live['last_location'] ?? null);

        return $location ? ['message' => $message, 'location' => $location, 'expires_at' => $live['expires_at'] ?? null] : null;
    }

    protected static function countViewer(ChatMessage $message, string $viewer): void
    {
        $meta    = (array) $message->meta;
        $viewers = (array) data_get($meta, 'live.viewers', []);
        if (array_is_list($viewers)) {
            $viewers = [];
        }
        $now = Carbon::now()->getTimestamp();
        // only write when this viewer is new or last seen over 20 s ago (the page polls every 10 s)
        if (isset($viewers[$viewer]) && $now - (int) $viewers[$viewer] < 20) {
            return;
        }
        $viewers[$viewer]      = $now;
        $viewers               = array_filter($viewers, fn ($seen) => $now - (int) $seen < 3600);
        $meta['live']['viewers'] = $viewers;
        $message->meta         = $meta;
        $message->saveQuietly();
    }

    /** This stop's proofs (photo / signature thumbnails). */
    protected static function proofs(Order $order, array $stop): array
    {
        $stopOf = DriverAppController::proofStopIds($order);
        $ids    = array_keys(array_filter($stopOf, fn ($placeId) => $placeId === $stop['place']->public_id));
        if (!$ids) {
            return [];
        }

        // only this run of the job: proofs from before the latest dispatch belong to an earlier one
        $dispatchedAt = $order->tracking_number_uuid
            ? TrackingStatus::where('tracking_number_uuid', $order->tracking_number_uuid)->where('code', 'DISPATCHED')->orderByDesc('id')->value('created_at')
            : null;

        return Proof::where('order_uuid', $order->uuid)->whereIn('subject_uuid', $ids)
            ->when($dispatchedAt, fn ($query) => $query->where('created_at', '>=', $dispatchedAt))
            ->with('file')->orderBy('created_at')->get()
            ->filter(fn (Proof $proof) => $proof->file && data_get($proof->data, 'stage') !== 'problem')
            ->map(fn (Proof $proof) => ['type' => (string) $proof->file->type === 'signature' ? 'signature' : 'photo', 'url' => $proof->file_url])
            ->values()->all();
    }

    protected static function address($place): ?string
    {
        $parts = array_filter([$place->street1, $place->street2, $place->city, $place->postal_code], fn ($part) => filled($part));

        return $parts ? implode(' ', $parts) : ($place->address ?? null);
    }

    public static function saveMeta(ChatChannel $channel, array $values): void
    {
        $channel->meta = array_merge((array) ($channel->meta ?? []), $values);
        $channel->saveQuietly();
    }
}
