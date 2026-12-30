import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { PayrollRunStatusEnum } from '@gauzy/contracts';
import { statusTone } from '../payroll-ui.helpers';

/** The status of a pay run: its word, with a dot in the color of its role. */
@Component({
	selector: 'ngx-payroll-status',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `<span class="dot" [class]="'dot ' + tone()" aria-hidden="true"></span
		>{{ 'PAYROLL.STATUS.' + status() | translate }}`,
	styles: `
		:host {
			display: inline-flex;
			align-items: center;
			gap: 0.5rem;
			font-size: 0.875rem;
			font-weight: 400;
			white-space: nowrap;
		}
		.dot {
			inline-size: 0.5rem;
			block-size: 0.5rem;
			border-radius: 50%;
			background: var(--text-hint-color);
		}
		.info {
			background: var(--color-info-default);
		}
		.warning {
			background: var(--color-warning-default);
		}
		.success {
			background: var(--color-success-default);
		}
		.muted {
			background: transparent;
			border: 1px solid var(--text-hint-color);
		}
	`
})
export class PayrollStatusComponent {
	readonly status = input.required<PayrollRunStatusEnum>();
	readonly tone = computed(() => statusTone(this.status()));
}
