import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { statusTone } from '../../common/case-status';
import { OrderReturnStatus, ResolutionStatus } from '../../models/returns.model';

/** The state of a return, a claim or an exchange in words, with a colored dot before it. */
@Component({
	selector: 'ngx-returns-status',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `<span class="dot" [attr.data-tone]="tone()" aria-hidden="true"></span
		><span data-test="status-text">{{ 'RETURNS.STATUS.' + status() | translate }}</span>`,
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
export class ReturnsStatusComponent {
	readonly status = input.required<OrderReturnStatus | ResolutionStatus>();
	protected readonly tone = computed(() => statusTone(this.status()));
}
