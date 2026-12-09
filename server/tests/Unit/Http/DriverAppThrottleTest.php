<?php

use Illuminate\Auth\GenericUser;
use Illuminate\Cache\ArrayStore;
use Illuminate\Cache\RateLimiter;
use Illuminate\Cache\Repository;
use Illuminate\Http\Exceptions\ThrottleRequestsException;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Routing\Middleware\ThrottleRequests;
use Illuminate\Support\Facades\Route;

/*
 * Driver app rate limits (9 Dec round trip): GPS uploads have their own bucket, so a backlog of queued points flushed
 * after a dead zone can never use up the limit that chat, status and proof sends share. The route table is read
 * from routes.php; the limits are run through Laravel's ThrottleRequests (the app's `throttle` alias).
 */

class DriverThrottleRouteEntry
{
    public function __construct(private array &$route)
    {
    }

    public function middleware(array|string $middleware): self
    {
        $this->route['middleware'] = is_array($middleware) ? $middleware : [$middleware];

        return $this;
    }

    /** where(), name() and the like: not about limits */
    public function __call(string $method, array $arguments): self
    {
        return $this;
    }
}

class DriverThrottleRouteRecorder
{
    public array $routes   = [];
    private array $pending = [];
    private array $stack   = [];

    public function prefix(?string $prefix): self
    {
        $this->pending['prefix'] = $prefix;

        return $this;
    }

    public function namespace(string $namespace): self
    {
        return $this;
    }

    public function middleware(array|string $middleware): self
    {
        $this->pending['middleware'] = is_array($middleware) ? $middleware : [$middleware];

        return $this;
    }

    public function group(array|callable $attributes, ?callable $callback = null): self
    {
        if (is_callable($attributes) && $callback === null) {
            $callback   = $attributes;
            $attributes = [];
        }
        $this->stack[] = array_merge($this->pending, $attributes);
        $this->pending = [];
        $callback?->__invoke($this);
        array_pop($this->stack);

        return $this;
    }

    public function __call(string $method, array $arguments): mixed
    {
        if (in_array($method, ['get', 'post', 'put', 'patch', 'delete', 'any'], true)) {
            return $this->record(strtoupper($method), $arguments[0]);
        }
        if ($method === 'match') {
            return $this->record('MATCH', $arguments[1]);
        }

        // fleetbaseRoutes and friends: not driver routes
        return $this;
    }

    private function record(string $method, string $uri): DriverThrottleRouteEntry
    {
        $prefixes       = array_values(array_filter(array_map(fn (array $group) => $group['prefix'] ?? null, $this->stack), fn ($prefix) => is_string($prefix) && $prefix !== ''));
        $this->routes[] = [
            'method'     => $method,
            'uri'        => implode('/', [...$prefixes, $uri]),
            'groups'     => array_merge(...array_map(fn (array $group) => (array) ($group['middleware'] ?? []), $this->stack ?: [[]])),
            'middleware' => [],
        ];

        return new DriverThrottleRouteEntry($this->routes[array_key_last($this->routes)]);
    }
}

/** The throttle specs of a driver route, outer group first: [[max, decay, prefix], ...]. */
function driverThrottles(string $method, string $uri): array
{
    static $routes = null;
    if ($routes === null) {
        config()->set('fleetops.api.routing.prefix', 'fleet-ops');
        config()->set('fleetops.api.routing.internal_prefix', 'int');
        $recorder = new DriverThrottleRouteRecorder();
        Route::swap($recorder);
        require dirname(__DIR__, 3) . '/src/routes.php';
        $routes = $recorder->routes;
    }
    foreach ($routes as $route) {
        if ($route['method'] === $method && $route['uri'] === 'fleet-ops/driver/v1/' . $uri) {
            $specs = array_filter([...$route['groups'], ...$route['middleware']], fn ($m) => is_string($m) && str_starts_with($m, 'throttle:'));

            return array_values(array_map(fn ($m) => explode(',', substr($m, strlen('throttle:'))), $specs));
        }
    }
    throw new RuntimeException("no route {$method} {$uri}");
}

/** Sends one request from the driver through the route's throttles; the status, and Retry-After on a 429. */
function driverSend(ThrottleRequests $throttle, string $method, string $uri): array
{
    $request = Request::create('/fleet-ops/driver/v1/' . $uri, $method);
    $request->setUserResolver(fn () => new GenericUser(['id' => 'driver-user-1']));

    $next = fn () => new Response('ok', 200);
    foreach (array_reverse(driverThrottles($method, $uri)) as [$max, $decay, $prefix]) {
        $inner = $next;
        $next  = fn ($request) => $throttle->handle($request, $inner, $max, $decay, $prefix);
    }
    try {
        return ['status' => $next($request)->getStatusCode(), 'retry_after' => null];
    } catch (ThrottleRequestsException $exception) {
        return ['status' => $exception->getStatusCode(), 'retry_after' => $exception->getHeaders()['Retry-After'] ?? null];
    }
}

function driverThrottle(): ThrottleRequests
{
    return new ThrottleRequests(new RateLimiter(new Repository(new ArrayStore())));
}

test('GPS uploads use their own 600 a minute bucket; every other driver route keeps the shared 240', function () {
    expect(driverThrottles('POST', 'location'))->toBe([['600', '1', 'driver-app-location']]);
    expect(driverThrottles('POST', 'locations'))->toBe([['600', '1', 'driver-app-location']]);
    expect(driverThrottles('POST', 'chats/{id}/messages'))->toBe([['240', '1', 'driver-app'], ['60', '1', 'driver-app-chat-send']]);
    expect(driverThrottles('GET', 'chats'))->toBe([['240', '1', 'driver-app']]);
    expect(driverThrottles('POST', 'orders/{id}/activity'))->toBe([['240', '1', 'driver-app']]);
    expect(driverThrottles('POST', 'orders/{id}/proofs/photo/{subjectId?}'))->toBe([['240', '1', 'driver-app']]);
    expect(driverThrottles('POST', 'auth/login'))->toBe([['5', '1', 'driver-app-login']]);
});

test('a 400 point GPS burst does not 429 the chat send, chat list or status update that follow', function () {
    $throttle = driverThrottle();
    $statuses = [];
    for ($i = 0; $i < 300; $i++) {
        $statuses[] = driverSend($throttle, 'POST', 'location')['status'];
    }
    for ($i = 0; $i < 100; $i++) {
        $statuses[] = driverSend($throttle, 'POST', 'locations')['status'];
    }
    expect(array_unique($statuses))->toBe([200]);

    expect(driverSend($throttle, 'POST', 'chats/{id}/messages')['status'])->toBe(200);
    expect(driverSend($throttle, 'GET', 'chats')['status'])->toBe(200);
    expect(driverSend($throttle, 'POST', 'orders/{id}/activity')['status'])->toBe(200);
});

test('past 600 points a minute only GPS gets 429, with Retry-After; chat still goes through', function () {
    $throttle = driverThrottle();
    for ($i = 0; $i < 600; $i++) {
        driverSend($throttle, 'POST', 'location');
    }
    $over = driverSend($throttle, 'POST', 'locations');
    expect($over['status'])->toBe(429);
    expect((int) $over['retry_after'])->toBeGreaterThan(0)->toBeLessThanOrEqual(60);

    expect(driverSend($throttle, 'POST', 'chats/{id}/messages')['status'])->toBe(200);
});

test('the shared bucket still stops at 240 and answers 429 with Retry-After; GPS is not affected', function () {
    $throttle = driverThrottle();
    for ($i = 0; $i < 240; $i++) {
        expect(driverSend($throttle, 'GET', 'chats')['status'])->toBe(200);
    }
    $over = driverSend($throttle, 'POST', 'chats/{id}/messages');
    expect($over['status'])->toBe(429);
    expect((int) $over['retry_after'])->toBeGreaterThan(0);

    expect(driverSend($throttle, 'POST', 'location')['status'])->toBe(200);
});
