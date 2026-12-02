import { module, test } from 'qunit';
import installLeafletIconFallback, { fallbackIconFor, PLACE_FALLBACK_ICON, VEHICLE_FALLBACK_ICON } from 'dummy/utils/leaflet-icon-fallback';

function fakeLeaflet() {
    function Icon() {}
    Icon.prototype._createImg = function (src) {
        const img = document.createElement('img');
        img.src = src;
        return img;
    };
    function Marker() {}
    Marker.prototype.options = { alt: 'Marker' };
    return { Icon, Marker };
}

function waitForSrc(img, prefix) {
    return new Promise((resolve, reject) => {
        const started = Date.now();
        const check = () => {
            if (img.src.startsWith(prefix)) return resolve();
            if (Date.now() - started > 3000) return reject(new Error('fallback not applied'));
            setTimeout(check, 20);
        };
        check();
    });
}

module('Unit | Utility | leaflet-icon-fallback', function () {
    test('installs once and drops the "Marker" alt text', function (assert) {
        const L = fakeLeaflet();
        assert.true(installLeafletIconFallback(L));
        assert.false(installLeafletIconFallback(L), 'second install is a no-op');
        assert.strictEqual(L.Marker.prototype.options.alt, '');
    });

    test('a marker image that fails to load shows the drawn icon instead of alt text', async function (assert) {
        const L = fakeLeaflet();
        installLeafletIconFallback(L);
        const img = L.Icon.prototype._createImg.call({}, '/does-not-exist/mini_bus.svg');
        img.alt = 'Marker';
        img.style.width = '24px';
        document.body.appendChild(img);

        await waitForSrc(img, 'data:image/svg+xml');

        assert.strictEqual(img.src, VEHICLE_FALLBACK_ICON);
        assert.strictEqual(img.alt, '');
        img.remove();
    });

    test('small or place-icons images get the place icon, others the vehicle icon', function (assert) {
        const place = document.createElement('img');
        place.setAttribute('src', 'https://x/static/place-icons/basic-building.png');
        const small = document.createElement('img');
        small.style.width = '16px';
        const vehicle = document.createElement('img');
        vehicle.style.width = '24px';

        assert.strictEqual(fallbackIconFor(place), PLACE_FALLBACK_ICON);
        assert.strictEqual(fallbackIconFor(small), PLACE_FALLBACK_ICON);
        assert.strictEqual(fallbackIconFor(vehicle), VEHICLE_FALLBACK_ICON);
    });
});
