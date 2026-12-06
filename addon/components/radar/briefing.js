import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { CATEGORY_ICONS, categoryLabel, categoryNote, summaryLine } from '../../utils/radar-text';

/** Below this a category tile is marked (orange score, border and left bar) — radar.png. */
export const HEALTHY_SCORE = 95;
const RING_LENGTH = 2 * Math.PI * 42;

export default class RadarBriefingComponent extends Component {
    @service intl;
    /** Which decision the pager shows (0-based); clamped when decisions go away. */
    @tracked index = 0;

    get hasDelta() {
        const delta = this.args.briefing?.score?.delta;

        return delta !== null && delta !== undefined;
    }

    get deltaText() {
        const delta = this.args.briefing?.score?.delta ?? 0;

        return delta > 0 ? `▲ ${delta}` : delta < 0 ? `▼ ${Math.abs(delta)}` : '±0';
    }

    get deltaStatus() {
        const delta = this.args.briefing?.score?.delta ?? 0;

        return delta > 0 ? 'success' : delta < 0 ? 'error' : 'gray';
    }

    get scoreValue() {
        return Math.max(0, Math.min(100, Number(this.args.briefing?.score?.value) || 0));
    }

    get scoreTone() {
        const value = this.scoreValue;
        return value >= HEALTHY_SCORE ? 'good' : value >= 70 ? 'warn' : 'bad';
    }

    get ringDash() {
        const filled = (RING_LENGTH * this.scoreValue) / 100;
        return `${filled.toFixed(1)} ${RING_LENGTH.toFixed(1)}`;
    }

    /** The muted line under the ring, in the user's language (server English as the fallback). */
    get summary() {
        return summaryLine(this.intl, this.args.counts, this.args.briefing?.score?.summary);
    }

    get categories() {
        return (this.args.briefing?.categories ?? []).map((category) => ({
            key: category.key,
            label: categoryLabel(this.intl, category),
            icon: CATEGORY_ICONS[category.key] ?? 'circle',
            score: category.score,
            isLow: (Number(category.score) || 0) < HEALTHY_SCORE,
            hasGaps: (category.gaps ?? []).length > 0,
            note: categoryNote(this.intl, category),
        }));
    }

    get decisions() {
        return this.args.briefing?.decisions ?? [];
    }

    get currentIndex() {
        return Math.min(this.index, Math.max(0, this.decisions.length - 1));
    }

    get current() {
        return this.decisions[this.currentIndex] ?? null;
    }

    get position() {
        return this.decisions.length ? this.currentIndex + 1 : 0;
    }

    get isFirst() {
        return this.currentIndex === 0;
    }

    get isLast() {
        return this.currentIndex >= this.decisions.length - 1;
    }

    @action previous() {
        this.index = Math.max(0, this.currentIndex - 1);
    }

    @action next() {
        this.index = Math.min(this.decisions.length - 1, this.currentIndex + 1);
    }
}
