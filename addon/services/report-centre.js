import Service, { inject as service } from '@ember/service';

const BASE = 'fleet-ops/report-centre';

/**
 * Report centre API: catalogue, definitions, runs, exports (direct download or background job) and
 * personal filter presets. Errors come back as `Error` with the server's (Thai) message.
 */
export default class ReportCentreService extends Service {
    @service fetch;

    catalogue() {
        return this.fetch.get(`${BASE}/catalogue`);
    }

    definition(key) {
        return this.fetch.get(`${BASE}/templates/${encodeURIComponent(key)}`);
    }

    run(source, body) {
        return this.fetch.post(`${this.sourcePath(source)}/run`, body);
    }

    copyToBuilder(key) {
        return this.fetch.post(`${BASE}/templates/${encodeURIComponent(key)}/copy`);
    }

    presets() {
        return this.fetch.get(`${BASE}/presets`);
    }

    savePreset(preset) {
        return this.fetch.post(`${BASE}/presets`, preset);
    }

    deletePreset(id) {
        return this.fetch.delete(`${BASE}/presets/${encodeURIComponent(id)}`);
    }

    exportStatus(id) {
        return this.fetch.get(`${BASE}/exports/${encodeURIComponent(id)}`);
    }

    recentExports() {
        return this.fetch.get(`${BASE}/exports`);
    }

    /**
     * Export every row of the range. Small exports come back as the file and are saved right away
     * (`{ downloaded: true }`); large ones start a background job (`{ queued: true, export }`) whose
     * link arrives in the bell.
     *
     * @param {{type: 'template'|'saved', key: string}} source
     */
    async export(source, body) {
        const url = [this.fetch.host, this.fetch.namespace, `${this.sourcePath(source)}/export`].filter(Boolean).join('/');
        const response = await fetch(url, {
            method: 'POST',
            credentials: this.fetch.credentials,
            headers: Object.assign(this.fetch.getHeaders(), { 'Content-Type': 'application/json' }),
            body: JSON.stringify(body),
        });

        const type = response.headers.get('content-type') ?? '';
        if (!response.ok || type.includes('application/json')) {
            const json = await response.json().catch(() => ({}));
            if (response.ok || response.status === 202) {
                return { queued: true, export: json.export };
            }
            throw new Error(json.errors?.[0] ?? response.statusText);
        }

        const blob = await response.blob();
        this.save(blob, this.fileName(response) ?? `report.${body.format}`);

        return { downloaded: true };
    }

    save(blob, fileName) {
        const href = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = href;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
    }

    fileName(response) {
        const disposition = response.headers.get('content-disposition') ?? '';
        const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
        if (star) {
            return decodeURIComponent(star[1]);
        }
        const plain = /filename="?([^";]+)"?/i.exec(disposition);

        return plain ? plain[1] : null;
    }

    sourcePath(source) {
        return source.type === 'saved' ? `${BASE}/saved/${encodeURIComponent(source.key)}` : `${BASE}/templates/${encodeURIComponent(source.key)}`;
    }
}
