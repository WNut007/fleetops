<?php

/*
 * Route planning speed and output: Valhalla distance tables are cached per server, profile and point list;
 * re-solves VROOM is asked several at once are sent together and read in order; every VROOM assignment
 * carries the road profile (truck / auto) its vehicle was planned with.
 */

use Fleetbase\FleetOps\Orchestration\Engines\VroomOrchestrationEngine;
use Fleetbase\FleetOps\Support\Routing\ValhallaClient;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;

function speedTestMatrixBoot(int $ttl = 21600): void
{
    Cache::swap(new Illuminate\Cache\Repository(new Illuminate\Cache\ArrayStore()));
    // no organization or system setting: the configured host is used
    Cache::put('fleetops:valhalla-connection:system', [[], []], 60);
    config(['fleetops.valhalla.host' => 'http://valhalla.test:8002', 'fleetops.valhalla.api_key' => null, 'fleetops.valhalla.matrix_cache_ttl' => $ttl]);
}

function speedTestMatrixFake(array &$sent): void
{
    Http::swap(new Illuminate\Http\Client\Factory());
    Http::fake(function ($request) use (&$sent) {
        $body   = $request->data();
        $sent[] = $body['costing'];
        $n      = count($body['sources']);
        $rows   = [];
        for ($i = 0; $i < $n; $i++) {
            for ($j = 0; $j < $n; $j++) {
                $rows[$i][$j] = ['time' => ($body['costing'] === 'truck' ? 2 : 1) * 60 * abs($i - $j), 'distance' => abs($i - $j)];
            }
        }

        return Http::response(['sources_to_targets' => $rows], 200);
    });
}

test('a distance table is fetched once per profile and point list, then served from the cache', function () {
    speedTestMatrixBoot();
    $sent = [];
    speedTestMatrixFake($sent);
    $points = [[100.50, 13.70], [100.60, 13.80], [100.70, 13.90]];

    $first = ValhallaClient::matrices($points, ['truck', 'auto', 'truck']);
    expect($sent)->toHaveCount(2)
        ->and(ValhallaClient::$lastCache)->toBe(['hit' => [], 'miss' => ['truck', 'auto']])
        ->and(array_keys($first))->toBe(['truck', 'auto'])
        ->and($first['truck']['durations'][0][2])->toBe(240)
        ->and($first['auto']['distances'][0][1])->toBe(1000);

    // same points: nothing is sent, the tables are identical
    $again = ValhallaClient::matrices($points, ['auto', 'truck']);
    expect($sent)->toHaveCount(2)
        ->and(ValhallaClient::$lastCache)->toBe(['hit' => ['auto', 'truck'], 'miss' => []])
        ->and(array_keys($again))->toBe(['auto', 'truck'])
        ->and($again['truck'])->toBe($first['truck']);

    // one profile cached, the other not: only the missing one is fetched
    ValhallaClient::matrices($points, ['truck', 'motor_scooter']);
    expect($sent)->toBe(['truck', 'auto', 'motor_scooter']);

    // another point list (even the same points in another order) is another table
    ValhallaClient::matrices(array_reverse($points), ['truck']);
    expect($sent)->toHaveCount(4);
});

test('with the matrix cache off every run asks Valhalla', function () {
    speedTestMatrixBoot(0);
    $sent = [];
    speedTestMatrixFake($sent);
    $points = [[100.50, 13.70], [100.60, 13.80]];

    ValhallaClient::matrices($points, ['auto']);
    ValhallaClient::matrices($points, ['auto']);
    expect($sent)->toBe(['auto', 'auto']);
});

test('several VROOM solves are sent together and answered in order, a failed one as null', function () {
    $sent = [];
    Http::swap(new Illuminate\Http\Client\Factory());
    Http::fake(function ($request) use (&$sent) {
        $mark   = $request->data()['mark'];
        $sent[] = $mark;

        return $mark === 'b' ? Http::response('busy', 503) : Http::response(['answer' => $mark], 200);
    });
    $engine = new class extends VroomOrchestrationEngine {
        protected function vroomSolveUrl(): string
        {
            return 'http://vroom.test:3000';
        }

        protected function vroomTimeout(): int
        {
            return 5;
        }
    };
    $many = (new ReflectionMethod($engine, 'callVroomMany'))->getClosure($engine);

    $answers = iterator_to_array($many([['mark' => 'a'], ['mark' => 'b'], ['mark' => 'c']]), false);
    expect($answers)->toBe([['answer' => 'a'], null, ['answer' => 'c']]);
    sort($sent);
    expect($sent)->toBe(['a', 'b', 'c']);
});

test('an engine that replaces callVroom gets the solves one by one, only as far as they are read', function () {
    $engine = new class extends VroomOrchestrationEngine {
        public array $calls = [];

        protected function callVroom(array $payload): array
        {
            $this->calls[] = $payload['mark'];
            if ($payload['mark'] === 'b') {
                throw new RuntimeException('down');
            }

            return ['answer' => $payload['mark']];
        }
    };
    $many = (new ReflectionMethod($engine, 'callVroomMany'))->getClosure($engine);

    foreach ($many([['mark' => 'a'], ['mark' => 'b'], ['mark' => 'c']]) as $i => $answer) {
        if ($i === 1) {
            expect($answer)->toBeNull();
            break;
        }
    }
    expect($engine->calls)->toBe(['a', 'b']);
});

test('every VROOM assignment carries the road profile its vehicle was planned with', function () {
    $engine  = new VroomOrchestrationEngine();
    $payload = (new ReflectionMethod($engine, 'planPayload'))->getClosure($engine);
    $map     = (new ReflectionMethod($engine, 'mapVroomResponse'))->getClosure($engine);
    $plan    = new Fleetbase\FleetOps\Orchestration\Support\PlanContext('Asia/Bangkok', Carbon\CarbonImmutable::parse('2026-12-14', 'Asia/Bangkok'), []);

    $reverse = [];
    $built   = $payload([], [
        ['id' => 'vehicle_six', 'driver_id' => null, 'profile' => 'truck', 'start' => [100.5, 13.7], 'capacity' => [10], 'time_window' => [0, 36000], 'max_travel_time' => 28800],
        ['id' => 'vehicle_van', 'driver_id' => 'driver_1', 'profile' => 'auto', 'start' => [100.5, 13.7], 'capacity' => [5], 'time_window' => [0, 36000], 'max_travel_time' => 28800],
    ], null, null, $plan, $reverse);
    expect(json_decode($built['vehicles'][0]['description'], true))->toBe(['vehicle_id' => 'vehicle_six', 'driver_id' => null, 'profile' => 'truck']);

    $result = $map(['routes' => [
        ['description' => $built['vehicles'][0]['description'], 'steps' => [['type' => 'job', 'id' => 7, 'arrival' => 1800000000]]],
        ['description' => $built['vehicles'][1]['description'], 'steps' => [['type' => 'delivery', 'id' => 8, 'arrival' => 1800000600]]],
    ]], [7 => 'order_a', 8 => 'order_b']);
    expect(array_column($result['assignments'], 'profile', 'order_id'))->toBe(['order_a' => 'truck', 'order_b' => 'auto']);
});

test('a failed solve in a batch is logged with its reason and size, and the API key is masked', function () {
    $logged = [];
    app()->instance('log', new class($logged) {
        public function __construct(private array &$logged)
        {
        }

        public function __call($method, $arguments)
        {
            $this->logged[] = [$method, ...$arguments];
        }
    });
    Illuminate\Support\Facades\Log::clearResolvedInstance('log');

    Http::swap(new Illuminate\Http\Client\Factory());
    Http::fake(function ($request) {
        $mark = $request->data()['mark'];
        if ($mark === 'c') {
            throw new Illuminate\Http\Client\ConnectionException('cURL error 28: timed out for http://vroom.test:3000?api_key=s3cret');
        }

        return $mark === 'b' ? Http::response(['code' => 2, 'error' => 'Invalid vehicles'], 400) : Http::response(['answer' => $mark], 200);
    });
    $engine = new class extends VroomOrchestrationEngine {
        protected function vroomSolveUrl(): string
        {
            return 'http://vroom.test:3000?api_key=s3cret';
        }

        protected function vroomTimeout(): int
        {
            return 5;
        }
    };
    $many = (new ReflectionMethod($engine, 'callVroomMany'))->getClosure($engine);

    $payload = fn (string $mark) => ['mark' => $mark, 'jobs' => [['id' => 1], ['id' => 2]], 'vehicles' => [['id' => 9, 'breaks' => [['id' => 1]]]]];
    $answers = iterator_to_array($many([$payload('a'), $payload('b'), $payload('c')], 'rest'), false);
    expect($answers)->toBe([['answer' => 'a'], null, null]);

    $warnings = array_values(array_filter($logged, fn ($l) => $l[0] === 'warning'));
    expect($warnings)->toHaveCount(1);
    [, $message, $context] = $warnings[0];
    expect($message)->toContain('2 of 3 parallel solves failed')
        ->and($context['purpose'])->toBe('rest')
        ->and($context['batch'])->toBe(3)
        ->and($context)->toHaveKeys(['elapsed_ms', 'timeout_s'])
        ->and(array_column($context['failed'], 'index'))->toBe([1, 2])
        ->and($context['failed'][0]['failure'])->toBe('HTTP 400: Invalid vehicles')
        ->and($context['failed'][0]['size'])->toMatchArray(['jobs' => 2, 'vehicles' => 1, 'breaks' => 1])
        ->and($context['failed'][1]['failure'])->toContain('ConnectionException')
        ->and(json_encode($logged))->not->toContain('s3cret');
});

test('a batch where every solve works logs nothing unless it is slow', function () {
    $logged = [];
    app()->instance('log', new class($logged) {
        public function __construct(private array &$logged)
        {
        }

        public function __call($method, $arguments)
        {
            $this->logged[] = [$method, ...$arguments];
        }
    });
    Illuminate\Support\Facades\Log::clearResolvedInstance('log');
    Http::swap(new Illuminate\Http\Client\Factory());
    Http::fake(fn ($request) => Http::response(['answer' => $request->data()['mark']], 200));
    $engine = new class extends VroomOrchestrationEngine {
        public int $slowMs = 60000;

        protected function vroomSolveUrl(): string
        {
            return 'http://vroom.test:3000';
        }

        protected function vroomTimeout(): int
        {
            return 5;
        }

        protected function vroomSlowBatchMs(): int
        {
            return $this->slowMs;
        }
    };
    $many = (new ReflectionMethod($engine, 'callVroomMany'))->getClosure($engine);

    iterator_to_array($many([['mark' => 'a'], ['mark' => 'b']]), false);
    expect($logged)->toBe([]);

    $engine->slowMs = -1;
    iterator_to_array($many([['mark' => 'a'], ['mark' => 'b']], 'idle_vehicle'), false);
    expect($logged)->toHaveCount(1)
        ->and($logged[0][0])->toBe('info')
        ->and($logged[0][1])->toContain('slow parallel solve batch')
        ->and($logged[0][2]['purpose'])->toBe('idle_vehicle');
});
