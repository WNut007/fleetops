<?php

use Fleetbase\FleetOps\Http\Controllers\Internal\v1\UiPreferenceController;
use Fleetbase\FleetOps\Support\NavOrderPreference;
use Illuminate\Http\Request;

/*
 * Console main menu order (docs/cc-menu-redesign.md §4): each user reads and writes only their own users.options key;
 * other option keys are kept; bad payloads are refused and nothing is saved.
 */

class UiPrefTestUser
{
    public array $options = [];
    public int $saves = 0;

    public function forceFill(array $attributes): self
    {
        foreach ($attributes as $key => $value) {
            $this->{$key} = $value;
        }

        return $this;
    }

    public function saveQuietly(): bool
    {
        $this->saves++;

        return true;
    }
}

function uiPrefRequest(string $method, ?UiPrefTestUser $user, array $body = []): Request
{
    $request = Request::create('/fleet-ops/int/v1/ui-preferences/nav-order', $method, [], [], [], ['CONTENT_TYPE' => 'application/json'], $body ? json_encode($body) : null);
    $request->setUserResolver(fn () => $user);

    return $request;
}

function uiPrefOrder(): array
{
    return [
        'groups' => ['settings', 'ops', 'res'],
        'items'  => ['top' => ['live', 'orders'], 'ops' => ['scheduler', 'orchestrator'], 'settings' => ['sub:settings-iam']],
    ];
}

test('a saved order is returned, other options untouched', function () {
    $user = new UiPrefTestUser();
    $user->options = ['theme' => 'slate'];
    $controller = new UiPreferenceController();

    $saved = $controller->saveNavOrder(uiPrefRequest('PUT', $user, ['order' => uiPrefOrder()]));
    expect($saved->getStatusCode())->toBe(200)
        ->and($user->saves)->toBe(1)
        ->and($user->options['theme'])->toBe('slate')
        ->and($user->options[NavOrderPreference::OPTION_KEY])->toBe(uiPrefOrder());

    $read = $controller->navOrder(uiPrefRequest('GET', $user));
    expect($read->getData(true))->toBe(['order' => uiPrefOrder()]);
});

test('no saved order reads as null', function () {
    $user = new UiPrefTestUser();
    $read = (new UiPreferenceController())->navOrder(uiPrefRequest('GET', $user));
    expect($read->getData(true))->toBe(['order' => null]);
});

test('null clears the order (reset) and keeps the other options', function () {
    $user = new UiPrefTestUser();
    $user->options = ['theme' => 'midnight', NavOrderPreference::OPTION_KEY => uiPrefOrder()];

    $response = (new UiPreferenceController())->saveNavOrder(uiPrefRequest('PUT', $user, ['order' => null]));
    expect($response->getStatusCode())->toBe(200)
        ->and($user->options)->toBe(['theme' => 'midnight']);
});

test('invalid payloads are refused and nothing is saved', function (mixed $order) {
    $user = new UiPrefTestUser();
    $user->options = ['theme' => 'light'];

    $response = (new UiPreferenceController())->saveNavOrder(uiPrefRequest('PUT', $user, ['order' => $order]));
    expect($response->getStatusCode())->toBe(422)
        ->and($user->saves)->toBe(0)
        ->and($user->options)->toBe(['theme' => 'light']);
})->with([
    'not an object'      => ['top'],
    'no items'           => [['groups' => ['ops']]],
    'id with markup'     => [['groups' => ['<b>'], 'items' => []]],
    'number id'          => [['groups' => [1], 'items' => []]],
    'items not a list'   => [['groups' => [], 'items' => ['ops' => ['a' => 'x']]]],
    'too many entries'   => [['groups' => [], 'items' => ['ops' => array_map(fn ($i) => 'i' . $i, range(1, 201))]]],
    'id too long'        => [['groups' => [str_repeat('a', 121)], 'items' => []]],
]);

test('duplicate ids are kept once', function () {
    $clean = NavOrderPreference::sanitize(['groups' => ['ops', 'ops', 'res'], 'items' => ['ops' => ['a', 'b', 'a']]]);
    expect($clean)->toBe(['groups' => ['ops', 'res'], 'items' => ['ops' => ['a', 'b']]]);
});

test('a stored order that is no longer valid reads as null', function () {
    expect(NavOrderPreference::fromOptions([NavOrderPreference::OPTION_KEY => 'garbage']))->toBeNull()
        ->and(NavOrderPreference::fromOptions(null))->toBeNull();
});

test('without a signed-in user both calls answer 401', function () {
    $controller = new UiPreferenceController();
    expect($controller->navOrder(uiPrefRequest('GET', null))->getStatusCode())->toBe(401)
        ->and($controller->saveNavOrder(uiPrefRequest('PUT', null, ['order' => null]))->getStatusCode())->toBe(401);
});

test('the routes are in the protected internal group', function () {
    $routes = str_replace("\r\n", "\n", file_get_contents(__DIR__ . '/../../../src/routes.php'));
    $protected = strpos($routes, "'fleetbase.protected',\n                            Fleetbase\\FleetOps\\Http\\Middleware\\TransformLocationMiddleware::class");
    expect($protected)->not->toBeFalse()
        ->and(strpos($routes, "\$router->get('ui-preferences/nav-order', 'UiPreferenceController@navOrder');"))->toBeGreaterThan($protected)
        ->and(strpos($routes, "\$router->put('ui-preferences/nav-order', 'UiPreferenceController@saveNavOrder');"))->toBeGreaterThan($protected);
});
