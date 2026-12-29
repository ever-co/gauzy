import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { ITaxZone } from '../tax-ui.models';

/** Where a record applies, in the codes it was written with (`CA / QC`). */
@Component({
	selector: 'ngx-tax-zone',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `
		@if (codes()) {
			<bdi dir="ltr">{{ codes() }}</bdi>
		}
		@if (zone().regionId) {
			<div [class.meta]="codes()">{{ 'TAX_ENGINE.ZONE.REGION' | translate }}</div>
		} @else if (!codes()) {
			{{ unplaced() | translate }}
		}
	`,
	styles: `
		.meta {
			font-size: 0.75rem;
			line-height: 1.125rem;
			color: var(--text-hint-color);
		}
	`
})
export class TaxZoneComponent {
	readonly zone = input.required<ITaxZone>();
	/** What it means that the record names no place, as a translation key: that differs from record to record. */
	readonly unplaced = input.required<string>();

	protected readonly codes = computed(() => {
		const { countryCode, provinceCode, postalCodePattern } = this.zone();
		return [countryCode, provinceCode, postalCodePattern].filter(Boolean).join(' / ');
	});
}
