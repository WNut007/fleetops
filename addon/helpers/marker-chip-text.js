import { helper } from '@ember/component/helper';
import { markerChipContent } from '../utils/live-map-markers';
import { mapChipText } from '../utils/map-chip';

/** {{marker-chip-text "vehicle" record}} -> "Isuzu NLR #032 · TRK-032", the text of a marker's hover chip. */
export function markerChipText([type, record]) {
    return record ? mapChipText(markerChipContent(type, record)) : '';
}

export default helper(markerChipText);
