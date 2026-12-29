import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { NbButtonModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PageRefusal } from '../../common/refusal';

const REFUSAL_KEYS: Readonly<Record<PageRefusal, string>> = {
	off: 'SUBSCRIPTIONS.NOTICE.OFF',
	permission: 'SUBSCRIPTIONS.NOTICE.PERMISSION',
	'not-found': 'SUBSCRIPTIONS.NOTICE.NOT_FOUND',
	failed: 'SUBSCRIPTIONS.NOTICE.FAILED'
};

/**
 * What a page says instead of its content, or above it: that it is loading, or in plain words why the API did not
 * answer. Trying again is offered only where it may help.
 */
@Component({
	selector: 'ngx-subscription-notice',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbButtonModule, NbSpinnerModule, TranslatePipe],
	template: `
		@if (refusal(); as reason) {
			<div class="notice" role="alert" data-test="notice" [attr.data-reason]="reason">
				<p>{{ key() | translate }}</p>
				@if (reason === 'failed') {
					<button nbButton size="small" status="basic" type="button" data-test="retry" (click)="retry.emit()">
						{{ 'BUTTONS.RETRY' | translate }}
					</button>
				}
			</div>
		} @else if (loading()) {
			<div class="loading" role="status" data-test="loading" [nbSpinner]="true">
				<span class="visually-hidden">{{ 'SUBSCRIPTIONS.LOADING' | translate }}</span>
			</div>
		}
	`,
	styles: [
		`
			:host {
				display: block;
				text-align: start;
			}
			.notice {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				gap: 0.75rem;
				margin-bottom: 1rem;
				padding: 1rem;
				border-radius: var(--gauzy-radius-sm, 0.375rem);
				box-shadow: inset 0 0 0 1px var(--gauzy-border-default-color, var(--border-basic-color-3));
				font-size: 0.75rem;
				line-height: 1rem;
			}
			.notice p {
				max-width: 44rem;
				margin: 0;
				font: inherit;
			}
			.loading {
				min-height: 6rem;
			}
			.visually-hidden {
				position: absolute;
				width: 1px;
				height: 1px;
				overflow: hidden;
				clip-path: inset(50%);
				white-space: nowrap;
			}
		`
	]
})
export class SubscriptionNoticeComponent {
	readonly refusal = input<PageRefusal | null>(null);
	readonly loading = input(false);
	readonly retry = output<void>();

	protected readonly key = computed(() => REFUSAL_KEYS[this.refusal() ?? 'failed']);
}
