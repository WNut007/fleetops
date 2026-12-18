import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import { PHOTO_STAGES } from '../../../utils/order-installations';

export default class OrderDetailsProofComponent extends Component {
    @service fetch;
    @tracked proofs = [];

    constructor(owner, { resource }) {
        super(...arguments);
        this.loadOrderProofs.perform(resource);
    }

    @task *loadOrderProofs(order) {
        if (!order?.id) {
            this.proofs = [];
            return;
        }

        const proofs = yield this.fetch.get(`orders/${order.id}/proofs`);

        this.proofs = this.#normalizeProofs(proofs);
    }

    @action reloadProofs() {
        this.loadOrderProofs.perform(this.args.resource);
    }

    // The API's default remarks end with the proof kind ("Verified by Signature"). A driver app
    // may send its own remarks (e.g. in Thai), so fall back to the captured data itself: a
    // signature carries its PNG as a data URL, a photo has a file URL, a scan only raw text.
    #getType(proof = {}) {
        const remarks = proof.remarks ?? '';
        if (remarks.endsWith('Photo')) return 'photo';
        if (remarks.endsWith('Scan')) return 'scan';
        if (remarks.endsWith('Signature')) return 'signature';
        if (typeof proof.raw === 'string' && proof.raw.startsWith('data:image')) return 'signature';
        if (proof.url) return 'photo';
        if (proof.raw) return 'scan';
        return undefined;
    }

    #normalizeProofs(proofs = []) {
        const seen = new Set();

        return proofs
            .filter((proof) => {
                const key = proof.uuid ?? proof.public_id ?? proof.id;
                if (!key || seen.has(key)) {
                    return false;
                }

                seen.add(key);
                return true;
            })
            .map((proof) => {
                // ShipCode: a QR code typed by hand in the driver app (data.method = manual_entry) and the
                // photo taken with it (data.manual_entry_for = that proof) are flagged and kept together
                const manualCode = proof.data?.method === 'manual_entry';
                const manualPhotoFor = proof.data?.manual_entry_for ?? null;
                const type = manualCode ? 'scan' : this.#getType(proof);

                return {
                    ...proof,
                    type,
                    manual: manualCode || Boolean(manualPhotoFor),
                    manualPhotoFor,
                    labelKey: this.#labelKey(proof, type, manualCode, manualPhotoFor),
                };
            })
            .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime())
            .reduce((cards, proof, index, all) => {
                // the photos of a typed code share its card: as cards of their own they end up in another grid row
                if (proof.manualPhotoFor && all.some((other) => other.public_id === proof.manualPhotoFor)) {
                    return cards;
                }
                cards.push({ ...proof, photos: all.filter((other) => other.manualPhotoFor && other.manualPhotoFor === proof.public_id) });
                return cards;
            }, []);
    }

    // Translation key for the API's default remarks; custom remarks are shown as written
    #labelKey(proof, type, manualCode, manualPhotoFor) {
        const base = 'fleetops-ui.components.order.details.proof';
        if (manualCode) return `${base}.manual-code`;
        if (manualPhotoFor) return `${base}.manual-photo`;
        if (PHOTO_STAGES.includes(proof.data?.stage)) return `installation.stages.${proof.data.stage}`;
        const remarks = proof.remarks ?? '';
        if (remarks === 'Verified by Photo') return `${base}.verified-by-photo`;
        if (remarks === 'Verified by Signature') return `${base}.verified-by-signature`;
        if (remarks === 'Verified by QR Code Scan') return `${base}.verified-by-scan`;
        return null;
    }
}
