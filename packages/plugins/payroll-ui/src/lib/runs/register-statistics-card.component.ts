import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NbCardModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { EMPTY } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { IPayrollStatistics } from '@gauzy/contracts';
import { PayrollSumComponent } from '../components/payroll-sum.component';
import { PayrollContextService } from '../services/payroll-context.service';
import { PayrollRunApiService } from '../services/payroll-run-api.service';

/**
 * What the organization has paid out so far, one card per currency, as `GET /payroll-run/statistics` answers it.
 * Amounts of two currencies are never added up, and nothing is shown before the first run is paid.
 */
@Component({
	selector: 'ngx-register-statistics-card',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbCardModule, PayrollSumComponent, TranslatePipe],
	template: `
		@if (hasFailed()) {
			<p class="failed" data-test="statistics-error">{{ 'PAYROLL.STATISTICS.ERROR' | translate }}</p>
		}
		@if (statistics().length) {
			<div class="cards">
				@for (total of statistics(); track total.currency) {
					<nb-card [attr.data-test]="'statistics-' + total.currency">
						<nb-card-body>
							<h5>{{ 'PAYROLL.STATISTICS.PAID_IN' | translate: { currency: total.currency } }}</h5>
							<ngx-payroll-sum
								[gross]="total.totalGrossPaid"
								[deductions]="total.totalDeductions"
								[net]="total.totalNetPaid"
								[currency]="total.currency"
								netLabel="PAYROLL.FIELDS.NET_PAID"
							></ngx-payroll-sum>
							<dl class="counts">
								<div>
									<dt>{{ 'PAYROLL.FIELDS.RUN_COUNT' | translate }}</dt>
									<dd data-test="run-count">{{ total.totalRuns }}</dd>
								</div>
								<div>
									<dt>{{ 'PAYROLL.FIELDS.EMPLOYEE_COUNT' | translate }}</dt>
									<dd data-test="employee-count">{{ total.totalEmployeesPaid }}</dd>
								</div>
							</dl>
						</nb-card-body>
					</nb-card>
				}
			</div>
		}
	`,
	styles: `
		:host {
			display: block;
		}
		.cards {
			display: grid;
			grid-template-columns: repeat(auto-fill, minmax(min(18rem, 100%), 1fr));
			gap: 1.5rem;
			margin-bottom: 1.5rem;
		}
		nb-card {
			margin: 0;
		}
		h5 {
			margin: 0 0 0.75rem;
			font-size: 0.9375rem;
			font-weight: 600;
			line-height: 1.5rem;
		}
		.counts {
			display: flex;
			flex-wrap: wrap;
			gap: 0.25rem 1.5rem;
			margin: 0.75rem 0 0;
			color: var(--text-hint-color);
			font-size: 0.8125rem;
			line-height: 1.25rem;
		}
		.counts div {
			display: flex;
			gap: 0.5rem;
		}
		.counts dt,
		.counts dd {
			margin: 0;
			font-weight: 400;
			font-variant-numeric: tabular-nums;
		}
		.failed {
			margin: 0 0 1rem;
			color: var(--text-hint-color);
			font-size: 0.875rem;
		}
	`
})
export class RegisterStatisticsCardComponent {
	readonly statistics = signal<IPayrollStatistics[]>([]);
	readonly hasFailed = signal(false);

	constructor() {
		const api = inject(PayrollRunApiService);
		inject(PayrollContextService)
			.scope$.pipe(
				tap(() => {
					this.statistics.set([]);
					this.hasFailed.set(false);
				}),
				switchMap(({ organizationId }) =>
					api.statistics(organizationId).pipe(
						// The runs below are still worth reading.
						catchError(() => {
							this.hasFailed.set(true);
							return EMPTY;
						})
					)
				),
				takeUntilDestroyed()
			)
			.subscribe((statistics) => this.statistics.set(statistics));
	}
}
