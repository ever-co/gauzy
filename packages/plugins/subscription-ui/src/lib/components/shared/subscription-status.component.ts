import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { STATUS_KEYS, StatusKind, statusTone } from '../../common/subscription-status';

/** The state of a subscription, a billing period or a billing run in words, with a colored dot before it. */
@Component({
	selector: 'ngx-subscription-status',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `<span class="dot" [attr.data-tone]="tone()" aria-hidden="true"></span
		><span data-test="status-text">{{ key() | translate }}</span>`,
	styles: [
		`
			:host {
				display: inline-flex;
				align-items: baseline;
				gap: 0.5rem;
				white-space: nowrap;
			}
			.dot {
				flex: none;
				width: 0.5rem;
				height: 0.5rem;
				border-radius: 50%;
				background: var(--text-disabled-color);
			}
			.dot[data-tone='good'] {
				background: var(--color-success-default);
			}
			.dot[data-tone='warn'] {
				background: var(--color-warning-default);
			}
			.dot[data-tone='bad'] {
				background: var(--color-danger-default);
			}
		`
	]
})
export class SubscriptionStatusComponent {
	readonly kind = input<StatusKind>('subscription');
	readonly status = input.required<string>();

	protected readonly tone = computed(() => statusTone(this.kind(), this.status()));
	protected readonly key = computed(() => STATUS_KEYS[this.kind()] + this.status());
}
