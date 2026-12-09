import Component from '@glimmer/component';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';

/**
 * "ส่งออก ▾": Excel / PDF / CSV, each exporting every row of the range (not the screen page), and
 * "ส่งอีเมลอัตโนมัติ…" disabled until scheduled email exists.
 */
export default class ReportCentreExportMenuComponent extends Component {
    @service intl;

    get formats() {
        const total = Number(this.args.total ?? 0);
        const pdfMax = Number(this.args.pdfMaxRows ?? 5000);
        const pdfTooLarge = total > pdfMax;

        return [
            { key: 'xlsx', icon: 'file-excel', label: this.intl.t('report-centre.export.excel'), hint: this.intl.t('report-centre.export.excel-hint') },
            {
                key: 'pdf',
                icon: 'file-pdf',
                label: this.intl.t('report-centre.export.pdf'),
                hint: pdfTooLarge ? this.intl.t('report-centre.export.pdf-too-large', { max: pdfMax.toLocaleString() }) : this.intl.t('report-centre.export.pdf-hint'),
                disabled: pdfTooLarge,
                reason: pdfTooLarge ? this.intl.t('report-centre.export.pdf-too-large', { max: pdfMax.toLocaleString() }) : null,
            },
            { key: 'csv', icon: 'file-csv', label: this.intl.t('report-centre.export.csv'), hint: this.intl.t('report-centre.export.csv-hint') },
        ];
    }

    @action choose(format, dropdown) {
        dropdown?.actions?.close?.();
        this.args.onExport?.(format);
    }
}
