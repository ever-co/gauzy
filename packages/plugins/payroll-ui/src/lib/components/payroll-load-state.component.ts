import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbAlertModule, NbButtonModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PayrollView } from '../payroll-ui.helpers';

/** What a page shows while its content loads, and when it cannot be shown. */
@Component({
	selector: 'ngx-payroll-load-state',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAlertModule, NbButtonModule, NbSpinnerModule, TranslatePipe],
	template: `
		@switch (view()) {
			@case ('loading') {
				<div class="loading" data-test="loading" [nbSpinner]="true"></div>
			}
			@case ('notFound') {
				<p data-test="not-found">{{ 'PAYROLL.STATE.NOT_FOUND' | translate }}</p>
			}
			@case ('forbidden') {
				<p data-test="forbidden">{{ 'PAYROLL.STATE.FORBIDDEN' | translate }}</p>
			}
			@case ('error') {
				<nb-alert status="danger" role="alert" data-test="load-error">{{
					'PAYROLL.STATE.ERROR' | translate
				}}</nb-alert>
				<button nbButton size="small" type="button" data-test="retry" (click)="retry.emit()">
					{{ 'PAYROLL.STATE.RETRY' | translate }}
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
export class PayrollLoadStateComponent {
	readonly view = input.required<PayrollView>();
	readonly retry = output<void>();
}
