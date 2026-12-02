<?php

use Fleetbase\FleetOps\Support\BundledAssets;

$base = 'https://api.test/fleetops-assets';

test('upstream flb-assets urls in every form point at the bundled copies', function () use ($base) {
    expect(BundledAssets::rewrite('https://flb-assets.s3-ap-southeast-1.amazonaws.com/static/vehicle-icons/mini_bus.svg', $base))
        ->toBe($base . '/static/vehicle-icons/mini_bus.svg')
        ->and(BundledAssets::rewrite('https://flb-assets.s3.ap-southeast-1.amazonaws.com/static/image-file-icon.png', $base))
        ->toBe($base . '/static/image-file-icon.png')
        ->and(BundledAssets::rewrite('https://s3.ap-southeast-1.amazonaws.com/flb-assets/static/no-avatar.png', $base))
        ->toBe($base . '/static/no-avatar.png');
});

test('json escaped urls stay valid json and other hosts are left alone', function () use ($base) {
    $json = json_encode([
        'avatar_url' => 'https://flb-assets.s3-ap-southeast-1.amazonaws.com/static/vehicle-icons/taxi.svg',
        'photo_url'  => 'https://example.com/flb-assets/x.png',
        'note'       => 'flb-assets',
    ]);
    $decoded = json_decode(BundledAssets::rewrite($json, $base), true);

    expect($decoded['avatar_url'])->toBe($base . '/static/vehicle-icons/taxi.svg')
        ->and($decoded['photo_url'])->toBe('https://example.com/flb-assets/x.png')
        ->and($decoded['note'])->toBe('flb-assets');
});

test('every upstream vehicle icon name maps to a bundled drawing that exists', function () {
    $names = ['2_door_truck', '3_door_hatchback', '4_door_truck', '5_door_hatchback', 'ambulance', 'convertible', 'coupe', 'electric_car', 'fastback', 'full_size_suv', 'hot_hatch', 'large_ambulance', 'light_commercial_truck', 'light_commercial_van', 'limousine', 'mid_size_suv', 'mini_bus', 'mini_van', 'muscle_car', 'police_1', 'police_2', 'roadster', 'sedan', 'small_3_door_hatchback', 'small_5_door_hatchback', 'sportscar', 'station_wagon', 'taxi'];

    foreach ($names as $name) {
        expect(BundledAssets::vehicleIcons())->toHaveKey($name);
        expect(BundledAssets::directory() . '/' . BundledAssets::fileFor("static/vehicle-icons/{$name}.svg"))->toBeFile();
    }
    expect(BundledAssets::fileFor('static/vehicle-icons/mini_bus.svg'))->toBe('vehicle-van.svg')
        ->and(BundledAssets::fileFor('static/vehicle-icons/not_a_kind.svg'))->toBe('vehicle-car.svg');
});

test('other paths resolve to a fixed placeholder and never leave the bundle', function () {
    expect(BundledAssets::fileFor('static/place-icons/basic-building.png'))->toBe('place.svg')
        ->and(BundledAssets::fileFor('static/no-avatar.png'))->toBe('avatar.svg')
        ->and(BundledAssets::fileFor('static/parcels/medium.png'))->toBe('package.svg')
        ->and(BundledAssets::fileFor('../../.env'))->toBe('image.svg')
        ->and(BundledAssets::isUpstream('https://flb-assets.s3-ap-southeast-1.amazonaws.com/x.png'))->toBeTrue()
        ->and(BundledAssets::isUpstream('https://cdn.example.com/x.png'))->toBeFalse();
});

test('the base url is the configured api origin, not the proxied request host', function () {
    config(['app.url' => 'http://localhost:8000/']);
    $request = Illuminate\Http\Request::create('http://localhost/int/v1/vehicles');
    expect(BundledAssets::baseUrl($request))->toBe('http://localhost:8000/fleetops-assets');

    config(['app.url' => '']);
    expect(BundledAssets::baseUrl($request))->toBe('http://localhost/fleetops-assets');
});
