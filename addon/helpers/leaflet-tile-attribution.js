import { helper } from '@ember/component/helper';
import { getLeafletTileAttribution } from '../utils/leaflet-tile-url';

/**
 * The attribution a tile layer must show, from its URL (OpenStreetMap, plus CARTO for CARTO basemaps).
 *
 *   <layers.tile @url={{this.tileUrl}} @attribution={{leaflet-tile-attribution this.tileUrl}} />
 */
export default helper(function leafletTileAttribution([url]) {
    return getLeafletTileAttribution(url);
});
