import { module, test } from 'qunit';
import { getLeafletTileAttribution, getLeafletTileUrl, DEFAULT_LEAFLET_TILE_URL } from '@fleetbase/fleetops-engine/utils/leaflet-tile-url';

module('Unit | Utility | leaflet tile attribution', function () {
    test('OpenStreetMap tiles credit OpenStreetMap', function (assert) {
        const html = getLeafletTileAttribution(DEFAULT_LEAFLET_TILE_URL);
        assert.ok(html.includes('https://www.openstreetmap.org/copyright'));
        assert.notOk(html.includes('carto.com'));
    });

    test('CARTO basemaps credit OpenStreetMap and CARTO', function (assert) {
        const html = getLeafletTileAttribution('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png?api_key=x');
        assert.ok(html.includes('https://www.openstreetmap.org/copyright'));
        assert.ok(html.includes('https://carto.com/attribution/'));
    });

    test('an unknown or missing URL still credits OpenStreetMap', function (assert) {
        assert.ok(getLeafletTileAttribution('https://tiles.example.com/{z}/{x}/{y}.png').includes('OpenStreetMap'));
        assert.ok(getLeafletTileAttribution(undefined).includes('OpenStreetMap'));
    });

    test('tiles do not follow the theme', function (assert) {
        assert.strictEqual(getLeafletTileUrl({}, 'dark'), DEFAULT_LEAFLET_TILE_URL);
        assert.strictEqual(getLeafletTileUrl({}, 'light'), DEFAULT_LEAFLET_TILE_URL);
        const settings = { leafletTileUrl: 'https://tiles.example.com/{z}/{x}/{y}.png', leafletDarkTileUrl: 'https://dark.example.com/{z}/{x}/{y}.png' };
        assert.strictEqual(getLeafletTileUrl(settings, 'dark'), settings.leafletTileUrl);
    });
});
