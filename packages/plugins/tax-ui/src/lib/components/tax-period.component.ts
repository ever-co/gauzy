import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { DateValue } from '../tax-ui.models';

/** When a record applies. The days are those of UTC, as in the forms. */
@Component({
	selector: 'ngx-tax-period',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [DatePipe, TranslatePipe],
	template: `
		@if (startsAt(); as start) {
			<div>{{ 'TAX_ENGINE.PERIOD.FROM' | translate: { date: start | date: 'mediumDate' : 'UTC' } }}</div>
		}
		@if (endsAt(); as end) {
			<div>{{ 'TAX_ENGINE.PERIOD.BEFORE' | translate: { date: end | date: 'mediumDate' : 'UTC' } }}</div>
		}
		@if (!startsAt() && !endsAt()) {
			{{ 'TAX_ENGINE.PERIOD.ALWAYS' | translate }}
		}
	`
})
export class TaxPeriodComponent {
	readonly startsAt = input<DateValue | null | undefined>(null);
	readonly endsAt = input<DateValue | null | undefined>(null);
}
