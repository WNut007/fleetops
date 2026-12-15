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
export const BANGKOK = 'กรุงเทพมหานคร';

/** A name without its admin prefix: "แขวงสีกัน" -> "สีกัน", "อ.วังน้อย" -> "วังน้อย", "จังหวัดชลบุรี" -> "ชลบุรี". */
export function bareName(value) {
    const text = String(value ?? '').trim();
    if (!text) return '';
    if (/^(กรุงเทพ|กทม)/.test(text)) return BANGKOK;
    return text.replace(/^(ตำบล|แขวง|อำเภอ|เขต|จังหวัด|ต\.|อ\.|จ\.)\s*/, '').trim();
}

export function isBangkok(province) {
    return bareName(province) === BANGKOK;
}

/** Thai place: country TH or not set. */
export function isThai(country) {
    return !country || String(country).toUpperCase() === 'TH';
}

export default class ThaiAddressService extends Service {
    @tracked loaded = false;
    @tracked failed = false;
    #data = null;
    #byPostcode = null;
    #loading = null;
    #provinceList = null;
    #entryRows = [];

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
        this.#provinceList = null;
        this.#entryRows = (data.rows ?? []).map(([z, sub, , districtIndex, , lat, lng]) => {
            const [d, , provinceIndex] = data.districts[districtIndex];
            const [p, pe] = data.provinces[provinceIndex];
            return { p, pe, d, s: sub, z, lat, lng };
        });
        this.loaded = true;
        this.failed = false;
    }

    /** One flat row per ตำบล for utils/thai-address-entry.js. Empty until loaded. */
    get entryRows() {
        return this.loaded ? this.#entryRows : [];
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

    /* ── round 2 F: cascade (จังหวัด → อำเภอ → ตำบล) and checks ──────────── */

    /** Every จังหวัด, Thai order: [{ name, en }] */
    provinces() {
        if (!this.loaded) return [];
        this.#provinceList ??= this.#data.provinces.map(([name, en]) => ({ name, en })).sort((a, b) => a.name.localeCompare(b.name, 'th'));
        return this.#provinceList;
    }

    /** อำเภอ / เขต of a จังหวัด: [{ name, en, prefix, province }] */
    districts(province) {
        const key = bareName(province);
        if (!this.loaded || !key) return [];
        const index = this.#data.provinces.findIndex(([name]) => name === key);
        if (index < 0) return [];
        return this.#data.districts
            .filter((district) => district[2] === index)
            .map(([name, en, , prefix]) => ({ name, en, prefix, province: key }))
            .sort((a, b) => a.name.localeCompare(b.name, 'th'));
    }

    /** ตำบล / แขวง entries, narrowed by any of postcode / จังหวัด / อำเภอ (all optional). */
    tambons({ postcode = null, province = null, district = null } = {}) {
        if (!this.loaded) return [];
        const code = String(postcode ?? '').trim();
        const p = bareName(province);
        const d = bareName(district);
        const rows = /^\d{5}$/.test(code) ? (this.#byPostcode.get(code) ?? []) : p || d ? this.#data.rows : [];
        return rows
            .map((row) => this.#entry(row))
            .filter((entry) => (!p || entry.province === p) && (!d || entry.amphoe === d))
            .sort((a, b) => a.tambon.localeCompare(b.tambon, 'th'));
    }

    /**
     * Does a place's area match the dataset? null when there is nothing to check (not Thai, empty, or not loaded);
     * true / false otherwise. Prefixes (แขวง / ต. / เขต / อ. / จ.) are ignored.
     */
    matches(place) {
        if (!this.loaded || !isThai(place?.country)) return null;
        const values = {
            neighborhood: bareName(place?.neighborhood),
            city: bareName(place?.city),
            province: bareName(place?.province),
            postal_code: String(place?.postal_code ?? '').trim(),
        };
        if (!Object.values(values).some(Boolean)) return null;
        const pool = /^\d{5}$/.test(values.postal_code)
            ? this.lookupPostcode(values.postal_code)
            : values.postal_code
              ? []
              : this.tambons({ province: values.province, district: values.city });
        if (!pool.length) return false;
        return pool.some(
            (entry) =>
                (!values.neighborhood || entry.tambon === values.neighborhood) && (!values.city || entry.amphoe === values.city) && (!values.province || entry.province === values.province)
        );
    }

    /** "30 ถนนวิภาวดีรังสิต แขวงสีกัน เขตดอนเมือง กรุงเทพมหานคร 10210" (Thai order, no country). */
    addressLine(place) {
        if (!place) return '';
        const street = [place.street1, place.street2].map((part) => String(part ?? '').trim()).filter(Boolean);
        if (!isThai(place.country)) {
            return [...street, place.neighborhood, place.city, [place.province, place.postal_code].filter(Boolean).join(' ')]
                .map((part) => String(part ?? '').trim())
                .filter(Boolean)
                .join(', ');
        }
        const province = bareName(place.province);
        const bangkok = isBangkok(province);
        const tambon = bareName(place.neighborhood);
        const amphoe = bareName(place.city);
        return [
            ...street,
            tambon ? `${bangkok ? 'แขวง' : 'ตำบล'}${tambon}` : null,
            amphoe ? `${bangkok ? 'เขต' : 'อำเภอ'}${amphoe}` : null,
            province ? (bangkok ? province : `จังหวัด${province}`) : null,
            String(place.postal_code ?? '').trim() || null,
        ]
            .filter(Boolean)
            .join(' ');
    }

    /** The place attributes an entry fills (existing columns only). */
    placeFields(entry) {
        if (!entry) return {};
        return { neighborhood: entry.tambon, city: entry.amphoe, province: entry.province, postal_code: entry.postcode, country: 'TH' };
    }
}
