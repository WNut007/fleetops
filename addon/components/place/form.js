import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { next } from '@ember/runloop';
import { bareName, isBangkok, isThai } from '../../services/thai-address';

const AREA_FIELDS = ['postal_code', 'neighborhood', 'city', 'province'];

/**
 * Place form (round 2 §F, addr.png): ชื่อ + ประเทศ, then พื้นที่ (postcode → ตำบล → อำเภอ → จังหวัด, cascading from
 * the bundled th-address.json), then ที่อยู่, พิกัด, โทรศัพท์, รหัสผ่านเข้าอาคาร. UI only: the values go into the
 * existing columns (ตำบล → neighborhood, อำเภอ → city, จังหวัด → province, postcode → postal_code). Other countries
 * get free-text City / State / Postcode.
 */
export default class PlaceFormComponent extends Component {
    @service thaiAddress;
    @service currentUser;
    @service intl;
    @tracked coordinatesInput;
    /** fields filled by the cascade (shown with "เติมอัตโนมัติ"); a field the user changes leaves the set */
    @tracked auto = {};
    @tracked postcodeUnknown = false;
    #tambonSelect = null;

    constructor() {
        super(...arguments);
        const resource = this.args.resource;
        // a new place starts in the company's country; an existing one opens exactly as saved
        // (after this render: the form has already read the country)
        if (resource?.isNew && !resource.country) {
            next(() => {
                if (this.isDestroying || this.isDestroyed || resource.country) return;
                resource.set?.('country', this.currentUser.company?.country || 'TH');
            });
        }
        if (isThai(resource?.country)) this.thaiAddress.load();
    }

    get resource() {
        return this.args.resource;
    }

    get isThai() {
        return isThai(this.resource?.country);
    }

    get isBangkok() {
        return isBangkok(this.resource?.province);
    }

    get hasProvince() {
        return Boolean(bareName(this.resource?.province));
    }

    /* labels: Bangkok แขวง / เขต, other provinces ตำบล / อำเภอ, unknown both */
    get tambonLabel() {
        if (!this.hasProvince) return this.intl.t('place.address-form.tambon');
        return this.intl.t(this.isBangkok ? 'place.address-form.khwaeng' : 'place.address-form.tambon-only');
    }

    get amphoeLabel() {
        if (!this.hasProvince) return this.intl.t('place.address-form.amphoe');
        return this.intl.t(this.isBangkok ? 'place.address-form.khet' : 'place.address-form.amphoe-only');
    }

    /* ── options ───────────────────────────────────────────────────────── */

    get provinceOptions() {
        return this.thaiAddress.provinces();
    }

    get districtOptions() {
        const province = this.resource?.province;
        if (bareName(province)) return this.thaiAddress.districts(province).map((district) => this.#districtOption(district));
        // no จังหวัด yet: every อำเภอ, searchable, with its จังหวัด
        return this.thaiAddress.provinces().flatMap((p) => this.thaiAddress.districts(p.name).map((district) => this.#districtOption(district)));
    }

    #districtOption(district) {
        return { ...district, label: `${district.prefix === 'เขต' ? 'เขต' : ''}${district.name}`, sub: district.province };
    }

    /** postcode → only that code's ตำบล (grouped under "รหัส 10210 มี 5 ตำบล/แขวง"); else the chosen อำเภอ / จังหวัด */
    get tambonOptions() {
        const code = String(this.resource?.postal_code ?? '').trim();
        if (/^\d{5}$/.test(code)) {
            const list = this.thaiAddress.lookupPostcode(code).map((entry) => this.#tambonOption(entry));
            if (list.length) return [{ groupName: this.intl.t('place.address-form.postcode-group', { code, count: list.length }), options: list }];
        }
        const province = this.resource?.province;
        const district = this.resource?.city;
        if (!bareName(province) && !bareName(district)) return [];
        return this.thaiAddress.tambons({ province, district }).map((entry) => this.#tambonOption(entry));
    }

    #tambonOption(entry) {
        const bangkok = entry.province === 'กรุงเทพมหานคร';
        return { ...entry, label: entry.tambon, sub: `${bangkok ? 'เขต' : 'อ.'}${entry.amphoe} · ${entry.province}` };
    }

    /** ตำบล by name anywhere in the country (top-down shortcut) */
    @action searchTambon(term) {
        const scoped = this.tambonOptions.flatMap((option) => option.options ?? [option]);
        const text = String(term ?? '').trim();
        if (scoped.length) return scoped.filter((option) => option.tambon.includes(text) || option.tambonEn.toLowerCase().includes(text.toLowerCase()));
        return this.thaiAddress.search(text, 30).map((entry) => this.#tambonOption(entry));
    }

    get selectedProvince() {
        const name = bareName(this.resource?.province);
        return name ? (this.provinceOptions.find((p) => p.name === name) ?? { name: this.resource.province }) : null;
    }

    get selectedDistrict() {
        const name = bareName(this.resource?.city);
        if (!name) return null;
        return this.districtOptions.find((d) => d.name === name && (!this.hasProvince || d.province === bareName(this.resource.province))) ?? { name, label: this.resource.city };
    }

    get selectedTambon() {
        const name = bareName(this.resource?.neighborhood);
        if (!name) return null;
        const options = this.tambonOptions.flatMap((option) => option.options ?? [option]);
        return options.find((o) => o.tambon === name && (!bareName(this.resource.city) || o.amphoe === bareName(this.resource.city))) ?? { tambon: name, label: this.resource.neighborhood };
    }

    /** saved values that don't fit the dataset: a warning only, nothing is changed */
    get mismatch() {
        return this.isThai && this.thaiAddress.matches(this.resource) === false;
    }

    get previewLine() {
        return this.thaiAddress.addressLine(this.resource);
    }

    /* ── changes ───────────────────────────────────────────────────────── */

    #set(changes, autoFields = []) {
        this.resource.setProperties(changes);
        const auto = { ...this.auto };
        for (const key of Object.keys(changes)) delete auto[key];
        for (const key of autoFields) if (changes[key]) auto[key] = true;
        this.auto = auto;
    }

    @action registerTambonSelect(api) {
        this.#tambonSelect = api;
    }

    @action async onPostcodeInput(event) {
        const value = String(event.target.value ?? '').trim();
        this.#set({ postal_code: value });
        this.postcodeUnknown = false;
        if (!this.isThai || !/^\d{5}$/.test(value)) return;
        await this.thaiAddress.load();
        if (String(this.resource.postal_code ?? '').trim() !== value) return; // typed on meanwhile
        const matches = this.thaiAddress.lookupPostcode(value);
        if (!matches.length) {
            this.postcodeUnknown = true;
            return;
        }
        if (matches.length === 1) return this.#apply(matches[0], ['neighborhood', 'city', 'province']);
        const current = matches.find((entry) => entry.tambon === bareName(this.resource.neighborhood) && (!bareName(this.resource.city) || entry.amphoe === bareName(this.resource.city)));
        if (current) return this.#apply(current, ['city', 'province']);
        // several: fill what they share, clear what no longer fits, and offer the ตำบล list
        const one = (key) => (new Set(matches.map((entry) => entry[key])).size === 1 ? matches[0][key] : null);
        const province = one('province');
        const amphoe = one('amphoe');
        const keepCity = matches.some((entry) => entry.amphoe === bareName(this.resource.city));
        const keepProvince = matches.some((entry) => entry.province === bareName(this.resource.province));
        const changes = { neighborhood: null };
        if (amphoe) changes.city = amphoe;
        else if (!keepCity) changes.city = null;
        if (province) changes.province = province;
        else if (!keepProvince) changes.province = null;
        this.#set(changes, ['city', 'province']);
        this.#tambonSelect?.actions?.open?.();
    }

    @action selectTambon(option) {
        if (!option) return;
        this.postcodeUnknown = false;
        this.#apply(option, ['city', 'province', 'postal_code']);
    }

    @action selectDistrict(option) {
        if (!option) return;
        const changes = { city: option.name };
        const autoFields = [];
        if (bareName(this.resource.province) !== option.province) {
            changes.province = option.province;
            autoFields.push('province');
        }
        const inDistrict = this.thaiAddress.tambons({ province: option.province, district: option.name });
        if (!inDistrict.some((entry) => entry.tambon === bareName(this.resource.neighborhood))) changes.neighborhood = null;
        if (!inDistrict.some((entry) => entry.postcode === String(this.resource.postal_code ?? '').trim())) changes.postal_code = null;
        this.postcodeUnknown = false;
        this.#set(changes, autoFields);
    }

    @action selectProvince(option) {
        if (!option || option.name === bareName(this.resource.province)) return;
        const changes = { province: option.name };
        const inProvince = this.thaiAddress.tambons({ province: option.name });
        if (!inProvince.some((entry) => entry.amphoe === bareName(this.resource.city))) changes.city = null;
        if (!inProvince.some((entry) => entry.tambon === bareName(this.resource.neighborhood) && (changes.city === undefined ? entry.amphoe === bareName(this.resource.city) : true))) {
            changes.neighborhood = null;
        }
        if (!inProvince.some((entry) => entry.postcode === String(this.resource.postal_code ?? '').trim())) changes.postal_code = null;
        if (changes.city === null) changes.neighborhood = null;
        this.postcodeUnknown = false;
        this.#set(changes);
    }

    @action onCountryChange(country) {
        this.resource.set('country', country);
        this.postcodeUnknown = false;
        this.auto = {};
        if (isThai(country)) this.thaiAddress.load();
    }

    /** free-text area fields (other countries) */
    @action setArea(field, event) {
        if (!AREA_FIELDS.includes(field)) return;
        this.#set({ [field]: event.target.value });
    }

    #apply(entry, autoFields) {
        const fields = this.thaiAddress.placeFields(entry);
        this.#set(fields, autoFields);
        // centre the pin on the ตำบล only when the place has no position yet; never move a pin the user set
        if (!this.resource.hasValidCoordinates && Number.isFinite(entry.lat) && Number.isFinite(entry.lng)) {
            if (typeof this.coordinatesInput?.updateCoordinates === 'function') this.coordinatesInput.updateCoordinates(entry.lat, entry.lng);
        }
    }

    /* ── kept ─────────────────────────────────────────────────────────── */

    /** older callers: a postcode choice from the order entry / import flow */
    @action applyAddress(entry) {
        this.#apply(entry, ['neighborhood', 'city', 'province']);
    }

    @action onAutocomplete(selected) {
        this.args.resource.setProperties({ ...selected });

        if (this.coordinatesInput && selected.location) {
            this.coordinatesInput.updateCoordinates(selected.location);
        }
    }
}
