import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { PayrollMoneyPipe } from './payroll-money.pipe';

/**
 * The sum at the foot of a payslip: what was earned, what is deducted, and under a rule what is left. Used for one run
 * and for everything paid in a currency.
 */
@Component({
	selector: 'ngx-payroll-sum',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [PayrollMoneyPipe, TranslatePipe],
	template: `
		<dl>
			<dt>{{ 'PAYROLL.FIELDS.GROSS' | translate }}</dt>
			<dd data-test="gross">{{ gross() | payrollMoney: currency() }}</dd>
			<dt>{{ 'PAYROLL.FIELDS.DEDUCTIONS' | translate }}</dt>
			<dd data-test="deductions">{{ (deductions() ? -deductions() : 0) | payrollMoney: currency() }}</dd>
			<dt class="net">{{ netLabel() | translate }}</dt>
			<dd class="net" data-test="net">{{ net() | payrollMoney: currency() }}</dd>
		</dl>
	`,
	styles: `
		:host {
			display: block;
		}
		dl {
			display: grid;
			grid-template-columns: 1fr auto;
			margin: 0;
			font-size: 0.875rem;
			line-height: 1.5rem;
		}
		dt,
		dd {
			margin: 0;
			font-weight: 400;
		}
		dt {
			padding-inline-end: 2rem;
			color: var(--text-hint-color);
		}
		dd {
			text-align: end;
			font-variant-numeric: tabular-nums;
		}
		.net {
			margin-top: 0.5rem;
			padding-top: 0.5rem;
			border-top: 1px solid var(--text-hint-color);
			color: var(--text-basic-color);
			font-size: 1.125rem;
			font-weight: 600;
		}
	`
})
export class PayrollSumComponent {
	readonly gross = input.required<number>();
	readonly deductions = input.required<number>();
	readonly net = input.required<number>();
	readonly currency = input.required<string>();
	readonly netLabel = input('PAYROLL.FIELDS.NET');
}
