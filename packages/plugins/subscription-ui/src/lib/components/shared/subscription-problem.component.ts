import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { changeRefusalKey, errorMessageOf } from '../../common/refusal';

/** Why a change was not made, in the language of the app, with the API's own words (English) under it. */
@Component({
	selector: 'ngx-subscription-problem',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [TranslatePipe],
	template: `
		<div role="alert">
			@if (error()) {
				<div class="problem" data-test="problem">
					<p>{{ key() | translate }}</p>
					@if (detail(); as text) {
						<p class="detail" lang="en">{{ text }}</p>
					}
				</div>
			}
		</div>
	`,
	styles: [
		`
			.problem {
				margin-top: 0.75rem;
				font-size: 0.75rem;
				line-height: 1rem;
				color: var(--text-danger-color);
			}
			p {
				margin: 0;
				font: inherit;
			}
			.detail {
				margin-top: 0.25rem;
				color: var(--text-hint-color);
				overflow-wrap: anywhere;
			}
		`
	]
})
export class SubscriptionProblemComponent {
	readonly error = input<unknown>(null);

	protected readonly key = computed(() => changeRefusalKey(this.error()));
	protected readonly detail = computed(() => errorMessageOf(this.error()));
}
