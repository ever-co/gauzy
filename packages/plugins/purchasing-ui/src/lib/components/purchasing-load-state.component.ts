import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbAlertModule, NbButtonModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PurchasingView } from '../purchasing-ui.helpers';

/** What a page shows while its content loads, and when it cannot be shown. */
@Component({
	selector: 'ngx-purchasing-load-state',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAlertModule, NbButtonModule, NbSpinnerModule, TranslatePipe],
	template: `
		@switch (view()) {
			@case ('loading') {
				<div class="loading" data-test="loading" [nbSpinner]="true"></div>
			}
			@case ('notFound') {
				<p data-test="not-found">{{ 'PURCHASING.STATE.NOT_FOUND' | translate }}</p>
			}
			@case ('forbidden') {
				<p data-test="forbidden">{{ 'PURCHASING.STATE.FORBIDDEN' | translate }}</p>
			}
			@case ('error') {
				<nb-alert status="danger" role="alert" data-test="load-error">{{
					'PURCHASING.STATE.ERROR' | translate
				}}</nb-alert>
				<button nbButton size="small" type="button" data-test="retry" (click)="retry.emit()">
					{{ 'PURCHASING.STATE.RETRY' | translate }}
				</button>
			}
		}
	`,
	styles: `
		.loading {
			min-height: 8rem;
		}
	`
})
export class PurchasingLoadStateComponent {
	readonly view = input.required<PurchasingView>();
	readonly retry = output<void>();
}
