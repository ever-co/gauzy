import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { NbAlertModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PurchasingError } from '../purchasing-ui.helpers';

/** Why a request was refused: the explanation in the user's language, and what the API said about the record. */
@Component({
	selector: 'ngx-purchasing-error',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAlertModule, TranslatePipe],
	template: `
		@if (error(); as problem) {
			<nb-alert status="danger" role="alert" data-test="error">
				<div>
					{{ problem.key | translate }}
					@if (problem.detail) {
						<small class="detail">{{ problem.detail }}</small>
					}
				</div>
			</nb-alert>
		}
	`,
	styles: `
		.detail {
			display: block;
			margin-top: 0.25rem;
			overflow-wrap: anywhere;
		}
	`
})
export class PurchasingErrorComponent {
	readonly error = input<PurchasingError | null>(null);
}
