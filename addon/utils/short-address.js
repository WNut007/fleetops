/**
 * A place in the live order panel: name · street, district, without postcode or country
 * ("ร้าน 1 · ถ.รังสิต-นครนายก, ธัญบุรี"). The card clamps it to two lines.
 */
const POSTCODE = /\b\d{5}\b/g;
const COUNTRY = /,?\s*(thailand|ประเทศไทย|ไทย|th)\s*$/i;

const clean = (text) =>
    String(text ?? '')
        .replace(POSTCODE, '')
        .replace(COUNTRY, '')
        .replace(/\s+,/g, ',')
        .replace(/,\s*,/g, ',')
        .replace(/[\s,]+$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

export default function shortAddress(place) {
    if (!place) return '';
    const name = clean(place.name);
    const street = clean(place.street1);
    const area = clean(place.district || place.neighborhood || place.city);
    const location = [street, area && !street.includes(area) ? area : null].filter(Boolean).join(', ');
    const parts = [name, location && location !== name ? location : null].filter(Boolean);
    return parts.length ? parts.join(' · ') : clean(place.address);
}
