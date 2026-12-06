import Service from '@ember/service';
import { tracked } from '@glimmer/tracking';

/**
 * Thai postcode / ตำบล / อำเภอ / จังหวัด reference (docs/order-entry/cc-order-entry.md §2), bundled with the engine as
 * /engines-dist/data/th-address.json and loaded once on first use — no external API.
 *
 * Data: github.com/kongvut/thai-province-data (MIT), see assets/data/th-address.LICENSE.txt; 77 provinces, 930
 * districts, 7,436 sub-districts with postcodes.
 *
 * Places keep the values in existing columns (no schema change): ตำบล -> neighborhood, อำเภอ -> city,
 * จังหวัด -> province, postcode -> postal_code (see placeFields()).
 */
export const DATA_URL = '/engines-dist/data/th-address.json';

export default class ThaiAddressService extends Service {
    @tracked loaded = false;
    @tracked failed = false;
    #data = null;
    #byPostcode = null;
    #loading = null;

    /** Load the dataset (once). Resolves to true when it is there. */
    load(fetchImpl = (url) => fetch(url).then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))) {
        if (this.loaded) return Promise.resolve(true);
        if (!this.#loading) {
            this.#loading = fetchImpl(DATA_URL)
                .then((data) => {
                    this.setData(data);
                    return true;
                })
                .catch(() => {
                    this.failed = true;
                    this.#loading = null;
                    return false;
                });
        }
        return this.#loading;
    }

    /** Use a dataset already in memory (tests, or a preloaded copy). */
    setData(data) {
        this.#data = data;
        this.#byPostcode = new Map();
        for (const row of data.rows ?? []) {
            const list = this.#byPostcode.get(row[0]) ?? [];
            list.push(row);
            this.#byPostcode.set(row[0], list);
        }
        this.loaded = true;
        this.failed = false;
    }

    #entry(row) {
        const [postcode, tambon, tambonEn, districtIndex, tambonPrefix, lat, lng] = row;
        const [amphoe, amphoeEn, provinceIndex, amphoePrefix] = this.#data.districts[districtIndex];
        const [province, provinceEn] = this.#data.provinces[provinceIndex];
        return { postcode, tambon, tambonEn, tambonPrefix, amphoe, amphoeEn, amphoePrefix, province, provinceEn, lat, lng };
    }

    /** Every ตำบล with this postcode (one -> fill all; several -> the user picks). Empty until loaded. */
    lookupPostcode(postcode) {
        const key = String(postcode ?? '').trim();
        if (!this.loaded || !/^\d{5}$/.test(key)) return [];
        return (this.#byPostcode.get(key) ?? []).map((row) => this.#entry(row));
    }

    /** Text search over ตำบล / อำเภอ / จังหวัด (Thai or English, any order), best matches first. */
    search(text, limit = 20) {
        const words = String(text ?? '')
            .toLowerCase()
            .replace(/(ต\.|ตำบล|แขวง|อ\.|อำเภอ|เขต|จ\.|จังหวัด)/g, ' ')
            .split(/\s+/)
            .filter(Boolean);
        if (!this.loaded || !words.length) return [];
        const out = [];
        for (const row of this.#data.rows) {
            const entry = this.#entry(row);
            const hay = `${entry.tambon} ${entry.amphoe} ${entry.province} ${entry.tambonEn} ${entry.amphoeEn} ${entry.provinceEn} ${entry.postcode}`.toLowerCase();
            if (words.every((word) => hay.includes(word))) {
                const starts = entry.tambon.startsWith(words[0]) || entry.tambonEn.toLowerCase().startsWith(words[0]) ? 0 : 1;
                out.push({ entry, starts });
            }
        }
        return out
            .sort((a, b) => a.starts - b.starts || a.entry.tambon.localeCompare(b.entry.tambon, 'th'))
            .slice(0, limit)
            .map((match) => match.entry);
    }

    /** "ต.ลำไทร อ.วังน้อย จ.พระนครศรีอยุธยา 13170" */
    label(entry) {
        if (!entry) return '';
        const bangkok = entry.province === 'กรุงเทพมหานคร';
        return `${bangkok ? 'แขวง' : 'ต.'}${entry.tambon} ${bangkok ? 'เขต' : 'อ.'}${entry.amphoe} ${bangkok ? '' : 'จ.'}${entry.province} ${entry.postcode}`.replace(/\s+/g, ' ').trim();
    }

    /**
     * What a postcode typed into a place means: Thai places only (country TH or empty). One ตำบล -> fill it; several ->
     * keep the ตำบล already typed when it is one of them, otherwise offer the choices.
     */
    async resolvePostcode(value, { country = null, tambon = null } = {}) {
        const code = String(value ?? '').trim();
        const thai = !country || String(country).toUpperCase() === 'TH';
        if (!thai || !/^\d{5}$/.test(code)) return { fill: null, choices: [] };
        await this.load();
        const matches = this.lookupPostcode(code);
        if (matches.length === 1) return { fill: matches[0], choices: [] };
        const current = matches.find((entry) => entry.tambon === tambon);
        return current ? { fill: current, choices: [] } : { fill: null, choices: matches };
    }

    /** The place attributes an entry fills (existing columns only). */
    placeFields(entry) {
        if (!entry) return {};
        return { neighborhood: entry.tambon, city: entry.amphoe, province: entry.province, postal_code: entry.postcode, country: 'TH' };
    }
}
