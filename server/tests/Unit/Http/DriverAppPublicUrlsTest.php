<?php

use Fleetbase\FleetOps\Http\Middleware\DriverAppPublicUrls;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * /driver/v1 answers carry links the phone can open: the APP_URL origin (localhost) becomes the
 * address the phone called, keeping APP_URL's port when the proxy dropped it from the Host header.
 */
function fleetops_public_urls(string $host, $response, string $appUrl = 'http://localhost:8000')
{
    config(['app.url' => $appUrl]);
    $request = Request::create('http://' . $host . '/driver/v1/issues', 'GET');

    return (new DriverAppPublicUrls())->handle($request, fn () => $response);
}

function fleetops_public_urls_body(): array
{
    return [
        'photos'    => [['id' => 'file_1', 'url' => 'http://localhost:8000/storage/uploads/c/issues/issue_x-1.jpg']],
        'photo_url' => 'http://localhost:8000/storage/uploads/c/photos/proof_y.png',
        'other'     => 'http://localhost:80001/x and https://cdn.example.com/a.jpg and http://localhost:8000.evil.test/z',
    ];
}

test('on the LAN address the file links point at it, with APP_URL\'s port (the proxy drops it)', function () {
    $response = fleetops_public_urls('192.168.1.163', new JsonResponse(fleetops_public_urls_body()));
    $body     = $response->getData(true);

    expect($body['photos'][0]['url'])->toBe('http://192.168.1.163:8000/storage/uploads/c/issues/issue_x-1.jpg')
        ->and($body['photo_url'])->toBe('http://192.168.1.163:8000/storage/uploads/c/photos/proof_y.png')
        ->and($body['other'])->toBe('http://localhost:80001/x and https://cdn.example.com/a.jpg and http://localhost:8000.evil.test/z');
});

test('a port in the Host header is kept', function () {
    $body = fleetops_public_urls('192.168.1.163:8443', new JsonResponse(fleetops_public_urls_body()))->getData(true);

    expect($body['photo_url'])->toStartWith('http://192.168.1.163:8443/storage/');
});

test('unescaped JSON is rewritten too', function () {
    $json     = json_encode(fleetops_public_urls_body(), JSON_UNESCAPED_SLASHES);
    $response = fleetops_public_urls('10.0.0.5', new Response($json, 200, ['Content-Type' => 'application/json']));

    expect(json_decode($response->getContent(), true)['photo_url'])->toBe('http://10.0.0.5:8000/storage/uploads/c/photos/proof_y.png');
});

test('called on the APP_URL host itself, or for a non-JSON answer, nothing changes', function () {
    $same = fleetops_public_urls('localhost', new JsonResponse(fleetops_public_urls_body()))->getData(true);
    $html = fleetops_public_urls('192.168.1.163', new Response('<a href="http://localhost:8000/x">x</a>', 200, ['Content-Type' => 'text/html']));

    expect($same['photo_url'])->toBe('http://localhost:8000/storage/uploads/c/photos/proof_y.png')
        ->and($html->getContent())->toBe('<a href="http://localhost:8000/x">x</a>');
});

test('an APP_URL without a port maps to the bare host', function () {
    $body = fleetops_public_urls('192.168.1.163', new JsonResponse(['u' => 'http://fleet.local/storage/a.jpg']), 'http://fleet.local')->getData(true);

    expect($body['u'])->toBe('http://192.168.1.163/storage/a.jpg');
});
