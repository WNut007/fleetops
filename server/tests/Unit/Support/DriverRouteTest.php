<?php

use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\FleetOps\Support\DriverRoute;
use Fleetbase\FleetOps\Tracking\TrackingProviderResult;
use Fleetbase\FleetOps\Tracking\TrackingStop;
use Fleetbase\LaravelMysqlSpatial\Types\Point;

/**
 * GET /driver/v1/orders/{id}/route: the start point the app sends, the polyline decoding and the
 * shape of the answer (stops in order, one leg per pair of consecutive points).
 */
class FleetOpsDriverRoutePlaceFake extends Place
{
    public function getAttribute($key)
    {
        return $this->attributes[$key] ?? null;
    }
}

function fleetops_driver_route_stop(string $key, ?Point $point, int $sequence, bool $completed = false, string $type = 'waypoint'): TrackingStop
{
    $place = new FleetOpsDriverRoutePlaceFake();
    $place->setRawAttributes(['uuid' => "uuid-{$key}", 'public_id' => "place_{$key}", 'name' => strtoupper($key), 'location' => $point], true);

    return new TrackingStop(uuid: "uuid-{$key}", publicId: "place_{$key}", type: $type, status: null, place: $place, completed: $completed, sequence: $sequence);
}

function fleetops_driver_route_order(): Order
{
    $order = new Order();
    $order->setRawAttributes(['uuid' => 'order-uuid', 'public_id' => 'order_route1'], true);

    return $order;
}

test('the start point is "lat,lng" and must be a real position', function () {
    $point = DriverRoute::parseFrom(' 13.7466 , 100.5393 ');

    expect($point->getLat())->toBe(13.7466)
        ->and($point->getLng())->toBe(100.5393)
        ->and(DriverRoute::parseFrom('100.5393'))->toBeNull()
        ->and(DriverRoute::parseFrom('abc,100'))->toBeNull()
        ->and(DriverRoute::parseFrom('91,100'))->toBeNull()
        ->and(DriverRoute::parseFrom('13,181'))->toBeNull()
        ->and(DriverRoute::parseFrom('0,0'))->toBeNull()
        ->and(DriverRoute::parseFrom('1,2,3'))->toBeNull();
});

test('an encoded polyline decodes to [lng, lat] pairs', function () {
    // the example from Google's encoded polyline format description
    expect(DriverRoute::decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'))->toBe([
        [-120.2, 38.5],
        [-120.95, 40.7],
        [-126.453, 43.252],
    ])->and(DriverRoute::decodePolyline(''))->toBe([]);
});

test('stops without a location are skipped, and remaining keeps only unfinished stops', function () {
    $stops = collect([
        fleetops_driver_route_stop('a', new Point(13.7466, 100.5393), 1, true, 'pickup'),
        fleetops_driver_route_stop('b', null, 2),
        fleetops_driver_route_stop('c', new Point(13.7318, 100.5698), 3),
    ]);

    expect(DriverRoute::routedStops($stops)->pluck('publicId')->all())->toBe(['place_a', 'place_c'])
        ->and(DriverRoute::routedStops($stops, true)->pluck('publicId')->all())->toBe(['place_c']);
});

test('a road route lists the stops in order and labels each leg by its ends', function () {
    $stops = collect([
        fleetops_driver_route_stop('a', new Point(13.7466, 100.5393), 1, true, 'waypoint'),
        fleetops_driver_route_stop('b', new Point(13.7462, 100.5347), 2),
    ]);
    $result = new TrackingProviderResult(
        provider: 'valhalla',
        distanceMeters: 2500.4,
        durationSeconds: 420.6,
        polyline: '_p~iF~ps|U_ulLnnqC',
        legs: [['distance_m' => 1200.2, 'duration_s' => 200.4], ['distance_m' => 1300.2, 'duration_s' => 220.2]],
        warnings: ['no_live_traffic'],
    );

    $route = DriverRoute::present(fleetops_driver_route_order(), new Point(13.75, 100.53), $stops, $result);

    expect($route['order'])->toBe('order_route1')
        ->and($route['provider'])->toBe('valhalla')
        ->and($route['road'])->toBeTrue()
        ->and($route['distance_m'])->toBe(2500)
        ->and($route['duration_s'])->toBe(421)
        ->and($route['polyline'])->toBe('_p~iF~ps|U_ulLnnqC')
        ->and($route['coordinates'])->toBe([[-120.2, 38.5], [-120.95, 40.7]])
        ->and($route['from'])->toBe([100.53, 13.75])
        ->and($route['stops'])->toBe([
            ['id' => 'place_a', 'sequence' => 1, 'type' => 'waypoint', 'name' => 'A', 'complete' => true, 'coordinates' => [100.5393, 13.7466]],
            ['id' => 'place_b', 'sequence' => 2, 'type' => 'waypoint', 'name' => 'B', 'complete' => false, 'coordinates' => [100.5347, 13.7462]],
        ])
        ->and($route['legs'])->toBe([
            ['index' => 0, 'from' => 'from', 'to' => 'place_a', 'distance_m' => 1200, 'duration_s' => 200],
            ['index' => 1, 'from' => 'place_a', 'to' => 'place_b', 'distance_m' => 1300, 'duration_s' => 220],
        ])
        ->and($route['warnings'])->toBe([]);
});

test('a straight-line estimate has no polyline and its line is the points themselves', function () {
    $stops = collect([
        fleetops_driver_route_stop('a', new Point(13.7466, 100.5393), 1),
        fleetops_driver_route_stop('b', new Point(13.7462, 100.5347), 2),
    ]);
    $result = new TrackingProviderResult(
        provider: 'calculated',
        distanceMeters: 500,
        durationSeconds: 51,
        legs: [['distance_m' => 500, 'duration_s' => 51]],
        warnings: ['provider_failed:valhalla', 'calculated_route_used'],
        confidence: 'low',
    );

    $route = DriverRoute::present(fleetops_driver_route_order(), null, $stops, $result);

    expect($route['road'])->toBeFalse()
        ->and($route['polyline'])->toBeNull()
        ->and($route['from'])->toBeNull()
        ->and($route['coordinates'])->toBe([[100.5393, 13.7466], [100.5347, 13.7462]])
        ->and($route['legs'])->toBe([['index' => 0, 'from' => 'place_a', 'to' => 'place_b', 'distance_m' => 500, 'duration_s' => 51]])
        ->and($route['warnings'])->toBe(['provider_failed:valhalla', 'calculated_route_used']);
});
