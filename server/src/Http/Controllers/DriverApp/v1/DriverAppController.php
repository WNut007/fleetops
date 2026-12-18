<?php

namespace Fleetbase\FleetOps\Http\Controllers\DriverApp\v1;

use Fleetbase\FleetOps\Flow\Activity;
use Fleetbase\FleetOps\Http\Controllers\Api\v1\DriverController as ApiDriverController;
use Fleetbase\FleetOps\Http\Controllers\Api\v1\OrderController as ApiOrderController;
use Fleetbase\FleetOps\Http\Middleware\AuthenticateDriverApp;
use Fleetbase\FleetOps\Http\Resources\v1\Driver as DriverResource;
use Fleetbase\FleetOps\Http\Resources\v1\Order as OrderResource;
use Fleetbase\FleetOps\Http\Resources\v1\Proof as ProofResource;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\InstallationJob;
use Fleetbase\FleetOps\Models\Issue;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Position;
use Fleetbase\FleetOps\Models\Proof;
use Fleetbase\FleetOps\Support\DriverAppToken;
use Fleetbase\FleetOps\Support\DriverRoute;
use Fleetbase\FleetOps\Support\InstallationRules;
use Fleetbase\FleetOps\Support\Installations;
use Fleetbase\FleetOps\Support\MailText;
use Fleetbase\FleetOps\Support\SocketChannels;
use Fleetbase\Support\SocketCluster\SocketToken;
use Fleetbase\LaravelMysqlSpatial\Types\Point;
use Fleetbase\Models\File;
use Fleetbase\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;
use Illuminate\Routing\Controller;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Laravel\Sanctum\PersonalAccessToken;

/**
 * The ShipCode driver app API (/driver/v1): a driver's own profile, jobs, status updates, proof of
 * delivery and GPS, and nothing of anyone else's.
 *
 * Every order route resolves the order among the signed-in driver's own assigned orders first and
 * answers 404 otherwise (an order of another driver is indistinguishable from a missing one). The
 * work itself is then done by the public API controllers, so status flow, proof handling, tracking,
 * notifications and events stay identical to the rest of the platform.
 */
class DriverAppController extends Controller
{
    /** Unfinished / finished order statuses for the job list scopes. */
    protected const FINISHED_STATUSES = ['completed', 'canceled'];

    protected const MESSAGES = [
        'en' => [
            'login_failed'     => 'The email/phone or password is incorrect.',
            'login_disabled'   => 'This driver login has been deactivated.',
            'no_profile'       => 'No driver profile is linked to this account.',
            'not_found'        => 'Order not found.',
            'activity_unknown' => 'This step is not available for the order right now.',
            'bad_location'     => 'The location is not valid.',
            'too_many_points'  => 'Send at most :max locations at a time.',
            'proof_required'   => 'Proof of delivery is required for this step.',
            'manual_photo_required' => 'Take a photo of the label or the goods when entering the code by hand.',
            'step_not_allowed' => 'This step is not a permitted next step for the order.',
            'order_finished'   => 'This order has already finished.',
            'stop_unknown'     => 'This stop is not part of the order.',
            'stop_done'        => 'This stop is already done.',
            'proof_mismatch'   => 'This proof belongs to another order or stop.',
            'installation_not_found'  => 'Installation job not found.',
            'installation_closed'     => 'This installation job is already closed.',
            'installation_crew_empty' => 'Send at least one crew member with a name.',
            'photo_stage_unknown'     => 'Choose which part of the installation the photo shows.',
            'photo_job_mismatch'      => 'This stop has no such installation job.',
            'waypoint_required' => 'Choose the stop (waypoint).',
            'route_unavailable' => 'No route can be worked out for this order right now.',
            'issue_report_required'  => 'Describe the problem.',
            'issue_report_too_long'  => 'The description can be at most :max characters.',
            'issue_type_unknown'     => 'Choose the kind of problem.',
            'issue_category_unknown' => 'This problem category is not available.',
            'issue_priority_unknown' => 'Choose how urgent the problem is.',
            'issue_order_forbidden'  => 'This order is not assigned to you.',
            'issue_too_many_photos'  => 'Attach at most :max photos.',
            'issue_photo_invalid'    => 'Photos must be JPEG images.',
            'issue_photo_too_large'  => 'Each photo can be at most :max MB.',
            'issue_type.vehicle_breakdown' => 'Vehicle breakdown',
            'issue_type.accident'          => 'Accident',
            'issue_type.damaged_goods'     => 'Damaged goods',
            'issue_type.failed_delivery'   => 'Delivery failed',
            'issue_type.traffic'           => 'Traffic',
            'issue_type.other'             => 'Other problem',
        ],
        'th' => [
            'login_failed'     => 'อีเมล/เบอร์โทร หรือรหัสผ่านไม่ถูกต้อง',
            'login_disabled'   => 'บัญชีคนขับนี้ถูกระงับการเข้าใช้งาน',
            'no_profile'       => 'บัญชีนี้ไม่ได้ผูกกับข้อมูลคนขับ',
            'not_found'        => 'ไม่พบออเดอร์',
            'activity_unknown' => 'ขั้นตอนนี้ยังทำไม่ได้สำหรับออเดอร์นี้',
            'bad_location'     => 'ตำแหน่งไม่ถูกต้อง',
            'too_many_points'  => 'ส่งตำแหน่งได้ครั้งละไม่เกิน :max จุด',
            'proof_required'   => 'ขั้นตอนนี้ต้องมีหลักฐานการส่งมอบ (POD)',
            'manual_photo_required' => 'เมื่อพิมพ์รหัสเอง ต้องถ่ายรูปป้ายหรือสินค้าแนบด้วย',
            'step_not_allowed' => 'ขั้นตอนนี้ไม่ใช่ขั้นถัดไปที่ทำได้ของออเดอร์',
            'order_finished'   => 'ออเดอร์นี้เสร็จสิ้นไปแล้ว',
            'stop_unknown'     => 'จุดนี้ไม่ได้อยู่ในออเดอร์นี้',
            'stop_done'        => 'จุดนี้ทำเสร็จแล้ว',
            'proof_mismatch'   => 'หลักฐานนี้เป็นของออเดอร์หรือจุดอื่น',
            'installation_not_found'  => 'ไม่พบใบงานติดตั้ง',
            'installation_closed'     => 'ใบงานติดตั้งนี้ปิดแล้ว',
            'installation_crew_empty' => 'กรุณาส่งชื่อทีมอย่างน้อย 1 คน',
            'photo_stage_unknown'     => 'กรุณาเลือกช่วงของรูป (ก่อน / ระหว่าง / หลัง / ปัญหา)',
            'photo_job_mismatch'      => 'จุดส่งนี้ไม่มีใบงานติดตั้งนี้',
            'waypoint_required' => 'กรุณาเลือกจุดส่ง',
            'route_unavailable' => 'ยังหาเส้นทางของออเดอร์นี้ไม่ได้',
            'issue_report_required'  => 'กรุณาระบุรายละเอียดปัญหา',
            'issue_report_too_long'  => 'รายละเอียดปัญหายาวได้ไม่เกิน :max ตัวอักษร',
            'issue_type_unknown'     => 'กรุณาเลือกประเภทปัญหา',
            'issue_category_unknown' => 'ไม่มีหมวดปัญหานี้',
            'issue_priority_unknown' => 'กรุณาเลือกระดับความเร่งด่วน',
            'issue_order_forbidden'  => 'ออเดอร์นี้ไม่ได้มอบหมายให้คุณ',
            'issue_too_many_photos'  => 'แนบรูปได้ไม่เกิน :max รูป',
            'issue_photo_invalid'    => 'รูปต้องเป็นไฟล์ JPEG',
            'issue_photo_too_large'  => 'รูปแต่ละรูปต้องไม่เกิน :max MB',
            'issue_type.vehicle_breakdown' => 'รถเสีย',
            'issue_type.accident'          => 'อุบัติเหตุ',
            'issue_type.damaged_goods'     => 'สินค้าเสียหาย',
            'issue_type.failed_delivery'   => 'ส่งของไม่สำเร็จ',
            'issue_type.traffic'           => 'การจราจร',
            'issue_type.other'             => 'ปัญหาอื่น ๆ',
        ],
    ];

    public const MAX_BATCH_LOCATIONS = 500;

    /** Problem reports (POST issues): what the app may send. */
    public const ISSUE_CATEGORIES   = ['driver'];
    public const ISSUE_TYPES        = ['vehicle_breakdown', 'accident', 'damaged_goods', 'failed_delivery', 'traffic', 'other'];
    public const ISSUE_PRIORITIES   = ['low', 'medium', 'high', 'critical'];
    public const ISSUE_MAX_PHOTOS   = 3;
    public const ISSUE_MAX_PHOTO_MB = 10;
    public const ISSUE_MAX_REPORT   = 5000;

    // -----------------------------------------------------------------------------------------
    // Authentication
    // -----------------------------------------------------------------------------------------

    /**
     * POST auth/login {identity, password, device_name?} → {token, expires_at, driver}
     */
    public function login(Request $request): JsonResponse
    {
        $identity = trim((string) $request->input('identity'));
        $password = (string) $request->input('password');
        $locale   = $this->requestLocale($request);

        $user = $identity === '' ? null : User::where(function ($query) use ($identity) {
            $query->where('email', $identity)->orWhere('phone', static::phone($identity));
        })->whereHas('driver')->first();

        if (!$user || !is_string($user->password) || !Hash::check($password, $user->password)) {
            return $this->error('login_failed', 401, $locale);
        }

        if (ApiDriverController::isLoginDeactivated($user)) {
            return $this->error('login_disabled', 403, $locale);
        }

        // The profile in the user's current company, else their first one
        $profiles = Driver::where('user_uuid', $user->uuid)->orderBy('id')->get();
        $driver   = $profiles->firstWhere('company_uuid', $user->company_uuid) ?? $profiles->first();
        if (!$driver) {
            return $this->error('no_profile', 403, $locale);
        }

        $expiresAt = now()->addDays(DriverAppToken::TTL_DAYS);
        $token     = $user->createToken(DriverAppToken::nameFor($driver->uuid), [DriverAppToken::ABILITY], $expiresAt);

        return response()->json([
            'token'      => $token->plainTextToken,
            'expires_at' => $expiresAt->toIso8601String(),
            'driver'     => (new DriverResource($driver))->resolve($request),
        ]);
    }

    /**
     * POST auth/logout: revokes the token of this device.
     */
    public function logout(Request $request): JsonResponse
    {
        $token = DriverAppToken::find($request->bearerToken());
        if ($token instanceof PersonalAccessToken && DriverAppToken::isDriverAppToken($token)) {
            $token->delete();
        }

        return response()->json(['status' => 'ok']);
    }

    // -----------------------------------------------------------------------------------------
    // The driver
    // -----------------------------------------------------------------------------------------

    public function me(Request $request)
    {
        return new DriverResource($this->driver($request)->loadMissing(['vehicle', 'user']));
    }

    /**
     * POST me/online {online?}: sets (or toggles) the driver's and their vehicle's online flag.
     */
    public function online(Request $request)
    {
        return app(ApiDriverController::class)->toggleOnline($this->driver($request)->public_id, $request);
    }

    /**
     * POST me/device {token, platform}: registers the device for push notifications.
     */
    public function device(Request $request)
    {
        return app(ApiDriverController::class)->registerDevice($this->driver($request)->public_id, $request);
    }

    /**
     * POST socket/token → a short-lived realtime socket token for this driver. The socket server
     * lets it subscribe only to the driver's own channels (themselves, their vehicle, their assigned
     * orders, their positions) — SocketChannels::narrow*. 404 while socket auth is switched off
     * (the app then connects anonymously, as the console does).
     */
    public function socketToken(Request $request)
    {
        if (!SocketToken::enabled()) {
            return response()->json(['error' => 'Socket authentication is not enabled.'], 404);
        }

        $principal = SocketChannels::driverPrincipal($request, $request->user());
        if (!$principal) {
            return $this->error('no_profile', 403, $this->requestLocale($request));
        }

        return response()->json(SocketToken::issue($principal));
    }

    // -----------------------------------------------------------------------------------------
    // Jobs
    // -----------------------------------------------------------------------------------------

    /**
     * GET orders?scope=active|history&page=&limit= — the driver's own assigned orders.
     * active: unfinished, soonest scheduled first; history: finished, newest first.
     */
    public function orders(Request $request)
    {
        $driver = $this->driver($request);
        $limit  = max(1, min(50, (int) $request->input('limit', 20)));
        $scope  = $request->input('scope', 'active') === 'history' ? 'history' : 'active';

        $query = Order::where('company_uuid', $driver->company_uuid)
            ->where('driver_assigned_uuid', $driver->uuid)
            ->whereNotNull('payload_uuid')
            ->with(['trackingNumber', 'trackingStatuses', 'driverAssigned', 'vehicleAssigned', 'customer', 'facilitator', 'payload.entities.destination', 'orderConfig']);

        if ($scope === 'history') {
            $query->whereIn('status', static::FINISHED_STATUSES)->orderByDesc('updated_at')->orderByDesc('id');
        } else {
            $query->whereNotIn('status', static::FINISHED_STATUSES)
                ->orderByRaw('scheduled_at is null')
                ->orderBy('scheduled_at')
                ->orderByDesc('created_at')
                ->orderByDesc('id');
        }

        $orders = $query->paginate($limit);
        $orders->getCollection()->each(fn (Order $order) => static::loadInstallations($order));

        return OrderResource::collection($orders);
    }

    public function order(Request $request, string $id)
    {
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        return static::withInstallations(app(ApiOrderController::class)->find($order->public_id, $request));
    }

    /** An order answer carries the installation job of each stop (`installations`, see Installations). */
    protected static function withInstallations(mixed $response): mixed
    {
        if ($response instanceof OrderResource && $response->resource instanceof Order) {
            static::loadInstallations($response->resource);
        }

        return $response;
    }

    protected static function loadInstallations(Order $order): void
    {
        if (Installations::appliesTo($order->orderConfig)) {
            $order->setRelation('installations', collect(Installations::forDriver($order)));
        }
    }

    /**
     * PUT installation-jobs/{id}/crew {crew: [{uuid?, name, role, present}]} — tick who came, or add
     * a name, on a job of one of the driver's own orders. Members left out of the list stay as they are.
     */
    public function installationCrew(Request $request, string $id)
    {
        $locale = $this->requestLocale($request);
        $job    = InstallationJob::where('company_uuid', $this->driver($request)->company_uuid)
            ->where(fn ($query) => $query->where('public_id', $id)->orWhere('uuid', $id))
            ->first();
        $order = $job ? $this->ownOrder($request, (string) $job->order_uuid) : null;
        if (!$order) {
            return $this->error('installation_not_found', 404, $locale);
        }
        if ($job->isClosed()) {
            return $this->error('installation_closed', 422, $locale);
        }

        $crew = Installations::crewInput($request->input('crew'));
        if (!$crew) {
            return $this->error('installation_crew_empty', 422, $locale);
        }

        Installations::syncCrew($job, $crew);

        return response()->json(collect(Installations::forDriver($order))->firstWhere('id', $job->public_id));
    }

    /**
     * GET orders/{id}/next — the steps the driver can take next (code, status, require_pod…).
     */
    public function next(Request $request, string $id)
    {
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        return app(ApiOrderController::class)->getNextActivity($order->public_id, $request);
    }

    /**
     * GET orders/{id}/route?from=lat,lng&remaining=1 — the road route through the order's stops
     * in order (pickup, waypoints, dropoff), from the driver's position when `from` is given and
     * through the unfinished stops only with `remaining`. Worked out on the server with the
     * organization's routing engine and cached per order (see DriverRoute).
     */
    public function route(Request $request, string $id)
    {
        $locale = $this->requestLocale($request);
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        $from = null;
        if (filled($request->query('from'))) {
            if (!$from = DriverRoute::parseFrom((string) $request->query('from'))) {
                return $this->error('bad_location', 422, $locale);
            }
        }

        $route = app(DriverRoute::class)->forOrder($order, $from, $request->boolean('remaining'));
        if ($route === null) {
            return $this->error('route_unavailable', 422, $locale);
        }
        if ($route['provider'] === 'none') {
            return $this->error('route_unavailable', 503, $locale);
        }

        return response()->json($route);
    }

    /**
     * POST orders/{id}/destination {waypoint} — the driver picks the stop they are heading to
     * (a multi-drop order). It becomes payload.current_waypoint, so the office sees the choice
     * before the first step there. A finished stop can't be chosen.
     */
    public function destination(Request $request, string $id)
    {
        $locale = $this->requestLocale($request);
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        $waypoint = trim((string) $request->input('waypoint'));
        if ($waypoint === '') {
            return $this->error('waypoint_required', 422, $locale);
        }

        $response = app(ApiOrderController::class)->setDestination($order->public_id, $waypoint);
        if ($response instanceof JsonResponse && $response->getStatusCode() >= 400) {
            $text = json_encode($response->getData(true), JSON_UNESCAPED_UNICODE);

            return $this->error(str_contains((string) $text, 'already done') ? 'stop_done' : 'stop_unknown', $response->getStatusCode(), $locale);
        }

        return static::withInstallations($response);
    }

    /**
     * POST orders/{id}/activity {code, proof_id?, waypoint?, reason_code?, note?, accepted_by_name?} — moves the order to the next step
     * named by its code. The step's definition comes from the order config (the next-step list),
     * never from the client, so the app cannot invent statuses or skip proof of delivery. An
     * installation step also needs its photos, crew and details (422 in the driver's language).
     */
    public function activity(Request $request, string $id)
    {
        $locale = $this->requestLocale($request);
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        $code = (string) $request->input('code');
        $next = app(ApiOrderController::class)->getNextActivity($order->public_id, $request);
        $list = $next instanceof JsonResponse ? $next->getData(true) : null;
        $list = is_array($list) && array_is_list($list) ? $list : [];
        $step = collect($list)->first(fn ($activity) => is_array($activity) && ($activity['code'] ?? null) === $code);

        if ($code === '' || !$step) {
            return $this->error('activity_unknown', 422, $locale);
        }

        $forward = static::forwardRequest($request, array_filter([
            'activity' => $step,
            'proof'    => $request->input('proof_id'),
            'waypoint' => $request->input('waypoint'),
        ] + Installations::stepInput($request), fn ($value) => $value !== null));

        $response = app(ApiOrderController::class)->updateActivity($order->public_id, $forward);

        // The order config's refusals are English sentences: answer them in the driver's language
        if ($response instanceof JsonResponse && $response->getStatusCode() >= 400) {
            $text = json_encode($response->getData(true), JSON_UNESCAPED_UNICODE);
            foreach (['not a stop of this order' => 'stop_unknown', 'stop is already done' => 'stop_done', 'Proof does not belong' => 'proof_mismatch', 'Proof of delivery is required' => 'proof_required','not a permitted next step' => 'step_not_allowed', 'already finished' => 'order_finished', 'already completed' => 'order_finished'] as $needle => $key) {
                if (str_contains((string) $text, $needle)) {
                    return $this->error($key, $response->getStatusCode(), $locale);
                }
            }

            // An installation step's refusal is already in the driver's language (InstallationRules)
            $message = data_get($response->getData(true), 'error');
            if (is_string($message) && InstallationRules::appliesTo(new Activity($step))) {
                return response()->json(['errors' => [$message], 'code' => 'installation_requirement'], $response->getStatusCode());
            }
        }

        return static::withInstallations($response);
    }

    /**
     * GET orders/{id}/proofs/{subjectId?} — the proofs taken on the driver's own order, oldest first.
     * Each names what it proves: `subject_uuid` as stored, and `stop` = the stop's place id
     * (`place_…`, as in payload.waypoints[].id) or null for a proof of the whole order. With a
     * stop's place id, only that stop's proofs.
     */
    public function proofs(Request $request, string $id, ?string $subjectId = null)
    {
        $locale = $this->requestLocale($request);
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        $stopOf = static::proofStopIds($order);
        $only   = null;
        if ($subjectId !== null) {
            $only = array_keys(array_filter($stopOf, fn ($placeId) => $placeId === $subjectId));
            if (!$only) {
                return $this->error('stop_unknown', 422, $locale);
            }
        }

        $proofs = Proof::where('order_uuid', $order->uuid)
            ->when($only !== null, fn ($query) => $query->whereIn('subject_uuid', $only))
            ->with('file')
            ->orderBy('created_at')
            ->get();

        return response()->json($proofs->map(fn (Proof $proof) => static::presentProof($order, $proof, $stopOf))->values());
    }

    /**
     * subject uuid => the stop's place id, for the order's stops: a pickup/dropoff place, and each
     * waypoint by its marker and by its place (a stop proof is stored against either).
     *
     * @return array<string, string>
     */
    public static function proofStopIds(Order $order): array
    {
        $payload = $order->payload;
        $stopOf  = [];
        if (!$payload) {
            return $stopOf;
        }

        foreach (['pickup', 'dropoff'] as $endpoint) {
            $place = $payload->{$endpoint};
            if ($place && $place->uuid) {
                $stopOf[$place->uuid] = $place->public_id;
            }
        }

        foreach ($payload->waypointMarkers()->with('place')->get() as $marker) {
            if ($marker->place) {
                $stopOf[$marker->uuid]       = $marker->place->public_id;
                $stopOf[$marker->place_uuid] = $marker->place->public_id;
            }
        }

        return $stopOf;
    }

    public static function presentProof(Order $order, Proof $proof, array $stopOf): array
    {
        $fileType = $proof->file ? (string) $proof->file->type : null;

        return [
            'id'           => $proof->public_id,
            'order_id'     => $order->public_id,
            'subject_uuid' => $proof->subject_uuid,
            'subject_type' => $proof->subject_uuid === $order->uuid ? 'order' : (isset($stopOf[$proof->subject_uuid]) ? 'stop' : 'other'),
            'stop'         => $stopOf[$proof->subject_uuid] ?? null,
            // as pod_method: signature, photo or scan (a QR/barcode scan has no file)
            'method'       => $fileType === 'signature' ? 'signature' : ($fileType !== null ? 'photo' : 'scan'),
            'url'          => $proof->file_url,
            'remarks'      => $proof->remarks,
            'data'         => $proof->data,
            'created_at'   => $proof->created_at?->toIso8601String(),
        ];
    }

    public function signature(Request $request, string $id, ?string $subjectId = null)
    {
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        return app(ApiOrderController::class)->captureSignature($request, $order->public_id, $subjectId);
    }

    /**
     * POST orders/{id}/proofs/photo[/{stop}] {photos, remarks?, stage?, installation_job?, taken_at?,
     * latitude?, longitude?, client_id?}. With `stage` the photo belongs to the stop's installation
     * job. `client_id` names the photo on the phone: sent again (an answer lost on a bad connection),
     * the stored proof is returned, so one photo never counts twice. Without them, as before.
     */
    public function photo(Request $request, string $id, ?string $subjectId = null)
    {
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        if ($request->filled('stage') || $request->filled('installation_job')) {
            return $this->installationPhoto($request, $order, $subjectId);
        }

        return app(ApiOrderController::class)->capturePhoto($request, $order->public_id, $subjectId);
    }

    protected function installationPhoto(Request $request, Order $order, ?string $subjectId)
    {
        $locale = $this->requestLocale($request);
        $stage  = $request->input('stage');
        if (!in_array($stage, InstallationJob::STAGES, true)) {
            return $this->error('photo_stage_unknown', 422, $locale);
        }

        $jobs = collect(Installations::forDriver($order));
        $job  = $request->filled('installation_job')
            ? $jobs->firstWhere('id', $request->input('installation_job'))
            : $jobs->firstWhere('stop', $subjectId);
        if (!$job || ($subjectId !== null && $job['stop'] !== $subjectId)) {
            return $this->error('photo_job_mismatch', 422, $locale);
        }

        $clientId = InstallationRules::text($request->input('client_id'));
        if ($clientId !== null) {
            $stored = Proof::where('order_uuid', $order->uuid)->where('data->client_id', $clientId)->whereNotNull('file_uuid')->first();
            if ($stored) {
                return new ProofResource($stored);
            }
        }

        $takenAt = null;
        try {
            $takenAt = $request->filled('taken_at') ? Carbon::parse($request->input('taken_at'))->toIso8601String() : null;
        } catch (Throwable) {
            // a photo with an unreadable time is kept; the office then sees when it arrived
        }
        $located = static::validPoint($request->input('latitude'), $request->input('longitude'));

        $data = array_filter([
            'stage'                 => $stage,
            'installation_job_uuid' => InstallationJob::where('public_id', $job['id'])->value('uuid'),
            'client_id'             => $clientId,
            'taken_at'              => $takenAt,
            'latitude'              => $located ? (float) $request->input('latitude') : null,
            'longitude'             => $located ? (float) $request->input('longitude') : null,
        ], fn ($value) => $value !== null);

        return app(ApiOrderController::class)->capturePhoto(
            static::forwardRequest($request, [
                'photos'  => $request->input('photos'),
                'remarks' => InstallationRules::text($request->input('remarks')) ?? 'Installation photo: ' . $stage,
                'data'    => $data,
            ]),
            $order->public_id,
            $job['stop']
        );
    }

    public function qr(Request $request, string $id, ?string $subjectId = null)
    {
        if (!$order = $this->ownOrder($request, $id)) {
            return $this->notFound($request);
        }

        if ($request->boolean('manual')) {
            return $this->manualCode($request, $order, $subjectId);
        }

        return app(ApiOrderController::class)->captureQrScan($request, $order->public_id, $subjectId);
    }

    /**
     * QR code typed by hand (label damaged, camera trouble): the code must still match, a photo of the
     * label or goods is required, and the proof is marked as entered manually so the office can see it.
     * Returns the code proof (its id goes into the activity's proof_id); the photo is stored next to it.
     */
    protected function manualCode(Request $request, Order $order, ?string $subjectId)
    {
        $photo = $request->input('photo');
        if (!is_string($photo) || trim($photo) === '') {
            return $this->error('manual_photo_required', 422, $this->requestLocale($request));
        }

        // One unit: if the photo can't be stored, the code proof is rolled back too (no code-only proof)
        DB::beginTransaction();
        try {
            $codeResponse = app(ApiOrderController::class)->captureQrScan(
                static::forwardRequest($request, ['code' => $request->input('code'), 'data' => ['method' => 'manual_entry']]),
                $order->public_id,
                $subjectId
            );

            $codeProof = $codeResponse instanceof ProofResource ? $codeResponse->resource : null;
            if (!$codeProof instanceof Proof) {
                // code didn't match (or no subject): pass the original error through
                DB::rollBack();

                return $codeResponse;
            }

            $codeProof->update(['remarks' => 'Verified by manually entered code (no scan)']);

            $photoResponse = app(ApiOrderController::class)->capturePhoto(
                static::forwardRequest($request, [
                    'photos'  => [$photo],
                    'remarks' => 'Photo for manually entered code',
                    'data'    => ['manual_entry_for' => $codeProof->public_id],
                ]),
                $order->public_id,
                $subjectId
            );

            if ($photoResponse instanceof JsonResponse && $photoResponse->getStatusCode() >= 400) {
                DB::rollBack();

                return $photoResponse;
            }

            DB::commit();
        } catch (\Throwable $e) {
            DB::rollBack();
            throw $e;
        }

        return new ProofResource($codeProof->refresh());
    }

    // -----------------------------------------------------------------------------------------
    // Problem reports
    // -----------------------------------------------------------------------------------------

    /**
     * POST issues {category: driver, type, priority, report, order_id?, photos?: [JPEG data URL]} → 201.
     * Stored as a Fleetbase issue (the office's Issues list) with the driver as reporter, the driver's
     * vehicle and last position, and the order when given. The console calls the group `type` and
     * the kind `category`; the app names them the other way round, so they are swapped on the way
     * in and out (issues.type = driver, issues.category = vehicle_breakdown…).
     */
    public function reportIssue(Request $request)
    {
        $driver = $this->driver($request);
        $locale = $this->requestLocale($request);

        [$input, $errorKey, $replace] = static::issueInput($request->all());
        if ($errorKey) {
            return $this->error($errorKey, 422, $locale, $replace);
        }

        // an order that is not one of the driver's (or doesn't exist) is refused alike
        $order = null;
        if ($input['order_id'] !== null && !($order = $this->ownOrder($request, $input['order_id']))) {
            return $this->error('issue_order_forbidden', 403, $locale);
        }

        $location = $driver->location instanceof Point ? $driver->location : new Point(0, 0);
        $label    = static::MESSAGES[$locale]['issue_type.' . $input['type']] ?? static::MESSAGES['en']['issue_type.' . $input['type']];
        $title    = $order ? $label . ' · ' . ($order->trackingNumber?->tracking_number ?? $order->public_id) : $label;
        $disk     = config('filesystems.default');
        $bucket   = config("filesystems.disks.{$disk}.bucket", config('filesystems.disks.s3.bucket'));

        // One unit: an issue whose photos could not be stored is not kept
        $issue = DB::transaction(function () use ($driver, $order, $input, $location, $title, $disk, $bucket) {
            $issue = Issue::create([
                'company_uuid'     => $driver->company_uuid,
                'reported_by_uuid' => $driver->user_uuid,
                'driver_uuid'      => $driver->uuid,
                'vehicle_uuid'     => $driver->vehicle_uuid,
                'order_uuid'       => $order?->uuid,
                'type'             => $input['category'],
                'category'         => $input['type'],
                'priority'         => $input['priority'],
                'report'           => $input['report'],
                'title'            => $title,
                'status'           => 'pending',
                'location'         => $location,
                'meta'             => ['source' => 'driver_app', 'order_id' => $order?->public_id],
            ]);

            foreach ($input['photos'] as $index => $contents) {
                $path = "uploads/{$driver->company_uuid}/issues/{$issue->public_id}-" . ($index + 1) . '.jpg';
                Storage::disk($disk)->put($path, $contents);
                File::create([
                    'company_uuid'      => $driver->company_uuid,
                    'uploader_uuid'     => $driver->user_uuid,
                    'name'              => basename($path),
                    'original_filename' => basename($path),
                    'extension'         => 'jpg',
                    'content_type'      => 'image/jpeg',
                    'path'              => $path,
                    'bucket'            => $bucket,
                    'type'              => 'issue_file',
                    'file_size'         => strlen($contents),
                ])->setKey($issue);
            }

            return $issue;
        });

        $issue->load(['files', 'order']);

        return response()->json(static::presentIssue($issue), 201);
    }

    /**
     * GET issues?page=&limit= — the problems the signed-in driver reported, newest first.
     */
    public function issues(Request $request)
    {
        $driver = $this->driver($request);
        $limit  = max(1, min(50, (int) $request->input('limit', 20)));

        $issues = Issue::where('company_uuid', $driver->company_uuid)
            ->where('driver_uuid', $driver->uuid)
            ->with(['files', 'order'])
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate($limit);

        return JsonResource::collection($issues->through(fn (Issue $issue) => static::presentIssue($issue)));
    }

    /**
     * The checked problem report: [input, null, []] or [[], error key, replacements]. The input has
     * category/type/priority, the trimmed report, order_id (null when none) and the photos as JPEG bytes.
     */
    public static function issueInput(array $raw): array
    {
        $fail = fn (string $key, array $replace = []) => [[], $key, $replace];

        $report = is_string($raw['report'] ?? null) ? trim($raw['report']) : '';
        if ($report === '') {
            return $fail('issue_report_required');
        }
        if (mb_strlen($report) > static::ISSUE_MAX_REPORT) {
            return $fail('issue_report_too_long', ['max' => static::ISSUE_MAX_REPORT]);
        }

        $type = $raw['type'] ?? null;
        if (!is_string($type) || !in_array($type, static::ISSUE_TYPES, true)) {
            return $fail('issue_type_unknown');
        }

        $category = $raw['category'] ?? 'driver';
        if (!is_string($category) || !in_array($category, static::ISSUE_CATEGORIES, true)) {
            return $fail('issue_category_unknown');
        }

        $priority = $raw['priority'] ?? 'medium';
        if (!is_string($priority) || !in_array($priority, static::ISSUE_PRIORITIES, true)) {
            return $fail('issue_priority_unknown');
        }

        $orderId = $raw['order_id'] ?? null;
        $orderId = is_string($orderId) && trim($orderId) !== '' ? trim($orderId) : null;

        $photos = $raw['photos'] ?? [];
        if (!is_array($photos)) {
            return $fail('issue_photo_invalid');
        }
        if (count($photos) > static::ISSUE_MAX_PHOTOS) {
            return $fail('issue_too_many_photos', ['max' => static::ISSUE_MAX_PHOTOS]);
        }

        $decoded = [];
        foreach (array_values($photos) as $photo) {
            $bytes = is_string($photo) ? static::jpegBytes($photo) : null;
            if ($bytes === null) {
                return $fail('issue_photo_invalid');
            }
            if (strlen($bytes) > static::ISSUE_MAX_PHOTO_MB * 1024 * 1024) {
                return $fail('issue_photo_too_large', ['max' => static::ISSUE_MAX_PHOTO_MB]);
            }
            $decoded[] = $bytes;
        }

        return [[
            'category' => $category,
            'type'     => $type,
            'priority' => $priority,
            'report'   => $report,
            'order_id' => $orderId,
            'photos'   => $decoded,
        ], null, []];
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

    /**
     * A problem report as the app reads it (category/type in the app's sense, see reportIssue).
     */
    public static function presentIssue(Issue $issue): array
    {
        $files = $issue->relationLoaded('files') ? $issue->getRelation('files') : collect();
        $order = $issue->relationLoaded('order') ? $issue->getRelation('order') : null;

        return [
            'id'         => $issue->public_id,
            'category'   => $issue->type,
            'type'       => $issue->category,
            'priority'   => $issue->priority,
            'status'     => $issue->status,
            'title'      => $issue->title,
            'report'     => $issue->report,
            'order_id'   => $order?->public_id ?? data_get($issue, 'meta.order_id'),
            'photos'     => collect($files)->sortBy('created_at')->map(fn ($file) => [
                'id'  => $file->public_id ?? $file->uuid,
                'url' => $file->url,
            ])->values()->all(),
            'created_at' => $issue->created_at?->toIso8601String(),
        ];
    }

    // -----------------------------------------------------------------------------------------
    // GPS
    // -----------------------------------------------------------------------------------------

    /**
     * POST location {latitude, longitude, heading?, speed?, altitude?} — the live position: updates
     * the driver and vehicle, the live map, geofences and order triggers (same as /v1 track).
     */
    public function location(Request $request)
    {
        if (!static::validPoint($request->input('latitude'), $request->input('longitude'))) {
            return $this->error('bad_location', 422, $this->requestLocale($request));
        }

        $driver = $this->driver($request);

        // The phone often reports the same fix twice within seconds (first fix + motion change when
        // going online): don't store a duplicate position or re-run the geofence/order triggers.
        // Compared with the last stored position (not the driver's updated_at, which going online
        // also moves, so the first real fix after going online would be dropped).
        $lastPosition = Position::where('company_uuid', $driver->company_uuid)
            ->where('subject_uuid', $driver->uuid)
            ->orderByDesc('created_at')
            ->first();
        if (static::isRepeatedFix($lastPosition, (float) $request->input('latitude'), (float) $request->input('longitude'))) {
            return new DriverResource($driver->loadMissing(['vehicle']));
        }

        return app(ApiDriverController::class)->track($driver->public_id, $request);
    }

    /**
     * Same coordinates (to ~0.1 m) as the last stored position, stored less than 15 s ago.
     */
    protected static function isRepeatedFix(?Position $lastPosition, float $latitude, float $longitude): bool
    {
        $point = $lastPosition?->coordinates;
        if (!$point instanceof Point || !$lastPosition->created_at) {
            return false;
        }

        return round($point->getLat(), 6) === round($latitude, 6)
            && round($point->getLng(), 6) === round($longitude, 6)
            && Carbon::parse($lastPosition->created_at)->diffInSeconds(Carbon::now()) < 15;
    }

    /**
     * POST locations {locations: [{latitude, longitude, heading?, speed?, altitude?, recorded_at}]}
     * — points kept by the app while offline. All but the newest are stored as position history at
     * their recorded time; the newest goes through location() as the live position.
     * Invalid points (out of range, no time, in the future) are skipped and counted.
     */
    public function locations(Request $request)
    {
        $locale = $this->requestLocale($request);
        $driver = $this->driver($request);
        $points = $request->input('locations');

        if (!is_array($points) || $points === []) {
            return $this->error('bad_location', 422, $locale);
        }

        if (count($points) > static::MAX_BATCH_LOCATIONS) {
            return $this->error('too_many_points', 422, $locale, ['max' => static::MAX_BATCH_LOCATIONS]);
        }

        $valid = collect($points)
            ->filter(fn ($point) => is_array($point) && static::validPoint($point['latitude'] ?? null, $point['longitude'] ?? null))
            ->map(function ($point) {
                try {
                    $point['_at'] = Carbon::parse($point['recorded_at'] ?? null);
                } catch (\Throwable $e) {
                    return null;
                }

                return $point;
            })
            ->filter(fn ($point) => $point && !empty($point['recorded_at']) && $point['_at']->lte(now()->addMinutes(2)))
            ->sortBy(fn ($point) => $point['_at']->getTimestamp())
            ->values();

        $stored = 0;
        if ($valid->isNotEmpty()) {
            $driver->loadMissing('vehicle');
            $orderUuid = $driver->getCurrentOrder()?->uuid;

            foreach ($valid->slice(0, -1) as $point) {
                foreach (array_filter([$driver, $driver->vehicle]) as $subject) {
                    $position = Position::create([
                        'company_uuid' => $driver->company_uuid,
                        'subject_uuid' => $subject->uuid,
                        'subject_type' => $subject->getMorphClass(),
                        'order_uuid'   => $orderUuid,
                        'coordinates'  => new Point((float) $point['latitude'], (float) $point['longitude']),
                        'heading'      => $point['heading'] ?? null,
                        'speed'        => $point['speed'] ?? null,
                        'altitude'     => $point['altitude'] ?? null,
                    ]);
                    $position->forceFill(['created_at' => $point['_at'], 'updated_at' => $point['_at']])->saveQuietly();
                }
                $stored++;
            }

            $latest  = $valid->last();
            $forward = static::forwardRequest($request, array_intersect_key($latest, array_flip(['latitude', 'longitude', 'heading', 'speed', 'altitude'])));
            app(ApiDriverController::class)->track($driver->public_id, $forward);
            $stored++;
        }

        return response()->json([
            'accepted' => $stored,
            'skipped'  => count($points) - $stored,
        ]);
    }

    // -----------------------------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------------------------

    /**
     * A new request carrying only the given input, for handing work to the public API controllers.
     * Request::duplicate() would keep the original JSON body, and Laravel reads a JSON request's
     * input from that body, so the forwarded input was silently ignored for JSON clients.
     */
    protected static function forwardRequest(Request $request, array $input): Request
    {
        $forward = Request::create($request->getUri(), $request->getMethod(), $input, [], [], ['HTTP_ACCEPT' => 'application/json']);
        $forward->setUserResolver($request->getUserResolver());
        $forward->setRouteResolver($request->getRouteResolver());
        if ($request->hasSession()) {
            $forward->setLaravelSession($request->session());
        }

        return $forward;
    }

    protected function driver(Request $request): Driver
    {
        return $request->attributes->get(AuthenticateDriverApp::DRIVER_ATTRIBUTE);
    }

    /**
     * One of the signed-in driver's assigned orders, by public id, uuid or internal id; else null.
     */
    protected function ownOrder(Request $request, string $id): ?Order
    {
        $driver = $this->driver($request);

        return Order::where('company_uuid', $driver->company_uuid)
            ->where('driver_assigned_uuid', $driver->uuid)
            ->where(function ($query) use ($id) {
                $query->where('public_id', $id)->orWhere('uuid', $id);
            })
            ->first();
    }

    protected static function validPoint($latitude, $longitude): bool
    {
        if (!is_numeric($latitude) || !is_numeric($longitude)) {
            return false;
        }

        $latitude  = (float) $latitude;
        $longitude = (float) $longitude;

        return $latitude >= -90 && $latitude <= 90 && $longitude >= -180 && $longitude <= 180
            && !($latitude == 0.0 && $longitude == 0.0);
    }

    protected static function phone(string $identity): string
    {
        $phone = preg_replace('/[\s\-()]/', '', $identity);
        // +66 followed by the local trunk 0 (an app that kept the 0): +660812345678 → +66812345678
        if (preg_match('/^\+?660(\d{8,9})$/', $phone, $match)) {
            return '+66' . $match[1];
        }
        if (str_starts_with($phone, '0') && strlen($phone) === 10) {
            // Thai local mobile number 0XXXXXXXXX → +66XXXXXXXXX
            return '+66' . substr($phone, 1);
        }

        return str_starts_with($phone, '+') ? $phone : '+' . $phone;
    }

    /**
     * The signed-in driver's language, else the Accept-Language header, else the platform default.
     */
    protected function requestLocale(Request $request): string
    {
        $driver = $request->attributes->get(AuthenticateDriverApp::DRIVER_ATTRIBUTE);
        if ($driver) {
            return MailText::localeFor($driver);
        }

        $header = strtolower(substr((string) $request->header('Accept-Language'), 0, 2));

        return isset(static::MESSAGES[$header]) ? $header : MailText::localeFor(null);
    }

    protected function notFound(Request $request): JsonResponse
    {
        return $this->error('not_found', 404, $this->requestLocale($request));
    }

    protected function error(string $key, int $status, string $locale, array $replace = []): JsonResponse
    {
        $message = static::MESSAGES[$locale][$key] ?? static::MESSAGES['en'][$key] ?? $key;
        foreach ($replace as $name => $value) {
            $message = str_replace(':' . $name, (string) $value, $message);
        }

        return response()->json(['errors' => [$message], 'code' => $key], $status);
    }
}
