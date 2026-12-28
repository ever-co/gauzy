import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { statusTone } from '../purchasing-ui.helpers';

/** The status of an order, a receipt or a term: its word, with a dot in the color of its role. */
@Component({
	selector: 'ngx-purchasing-status',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `<span class="dot" [class]="'dot ' + tone()" aria-hidden="true"></span>{{ key() | translate }}`,
	styles: `
		:host {
			display: inline-flex;
			align-items: center;
			gap: 0.5rem;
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
export class PurchasingStatusComponent {
	readonly kind = input.required<'ORDER' | 'RECEIPT' | 'TERM'>();
	readonly status = input.required<string>();
	readonly tone = computed(() => statusTone(this.status()));
	readonly key = computed(() => `PURCHASING.STATUS.${this.kind()}.${this.status()}`);
}
