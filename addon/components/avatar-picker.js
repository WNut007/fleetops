import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { pluralize } from 'ember-inflector';
import getModelName from '@fleetbase/ember-core/utils/get-model-name';
import isUuid from '@fleetbase/ember-core/utils/is-uuid';

const QUICK_PICKS = 6;

export default class AvatarPickerComponent extends Component {
    @service store;
    @service fetch;
    @tracked model;
    /** [{ key, label, value, url }] from <type>/avatars (custom uploads first, then the built-in icons) */
    @tracked options = [];
    @tracked type;
    @tracked endpoint;

    constructor(owner, { model, endpoint }) {
        super(...arguments);

        this.model = model;
        this.type = getModelName(model);
        this.endpoint = endpoint ?? `${pluralize(this.type)}/avatars`;
    }

    @action async load() {
        try {
            const list = await this.fetch.get(this.endpoint);
            const entries = Array.isArray(list) ? list.map((o) => [o.key ?? o.value, o.value]) : Object.entries(list ?? {});
            const options = [];
            for (const [key, value] of entries) {
                if (!value) continue;
                let url = value;
                if (isUuid(value)) {
                    const file = this.store.peekRecord('file', value) ?? (await this.store.findRecord('file', value).catch(() => null));
                    url = file?.url ?? null;
                }
                if (url) options.push({ key, label: humanizeKey(key), value, url });
            }
            if (!this.isDestroying) this.options = options;
        } catch {
            // the picker still shows the current icon; the lists stay empty
        }
    }

    get selectedValue() {
        return this.model?.avatar_url ?? null;
    }

    /** the first six; the selected one is always among them */
    get quickPicks() {
        const picks = this.options.slice(0, QUICK_PICKS);
        const selected = this.options.find((o) => o.value === this.selectedValue);
        if (selected && !picks.includes(selected)) picks.splice(QUICK_PICKS - 1, 1, selected);
        return picks;
    }

    get moreOptions() {
        return this.options.length > QUICK_PICKS ? this.options : [];
    }

    /**
     * Set the selected avatar
     *
     * @param {String} input
     */
    @action async selectAvatar(input) {
        // Normalize: empty -> clear to default
        if (!input) {
            const changed = this.model.avatar_url !== null || this.model.avatar_custom_url !== null;

            this.model.setProperties({
                avatar_url: null,
                avatar_custom_url: null,
            });

            if (changed) this.args.onSelect?.(this.model, null);
            return;
        }

        // UUID path: fetch File and use its URL
        if (isUuid(input)) {
            const id = input;

            // Correct Ember Data usage
            let file = this.store.peekRecord('file', id);
            if (!file) {
                try {
                    file = await this.store.findRecord('file', id);
                } catch (e) {
                    // Optional: surface a toast here if you want
                    return;
                }
            }
            if (!file) return;

            // No-op fast path
            if (this.model.avatar_url === file.id && this.model.avatar_custom_url === file.url) {
                this.args.onSelect?.(this.model, file.url);
                return;
            }

            this.model.setProperties({
                avatar_url: file.id,
                avatar_custom_url: file.url,
            });

            this.args.onSelect?.(this.model, file.url);
            return;
        }

        // URL path (treat any non-UUID string as a URL)
        const url = String(input);
        if (this.model.avatar_url === url && this.model.avatar_custom_url === null) {
            this.args.onSelect?.(this.model, url);
            return;
        }

        this.model.setProperties({
            avatar_url: url,
            avatar_custom_url: null,
        });

        this.args.onSelect?.(this.model, url);
    }
}

function humanizeKey(key) {
    return String(key ?? '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^./, (c) => c.toUpperCase());
}
