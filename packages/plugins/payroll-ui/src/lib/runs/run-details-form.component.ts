import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	untracked
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NbButtonModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { EMPTY } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { IPayrollRun, PayrollFrequencyEnum } from '@gauzy/contracts';
import { PayrollErrorComponent } from '../components/payroll-error.component';
import { PayrollPickerComponent } from '../components/payroll-picker.component';
import { dayField, monthOf, PayrollError } from '../payroll-ui.helpers';
import { PAYROLL_FREQUENCIES, PayrollChoice, PayrollRunDetails } from '../payroll-ui.types';
import { PayrollDirectoryService } from '../services/payroll-directory.service';

/** The period, the pay date, the frequency, the currency and the notes of a run: a new one, or a draft. */
@Component({
	selector: 'ngx-run-details-form',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbButtonModule,
		NbInputModule,
		NbSelectModule,
		PayrollErrorComponent,
		PayrollPickerComponent,
		TranslatePipe
	],
	templateUrl: './run-details-form.component.html',
	styleUrl: '../payroll-ui.scss'
})
export class RunDetailsFormComponent {
	/** The draft whose details are edited; none for a new run. */
	readonly run = input<IPayrollRun | null>(null);
	/** The currency a new run starts with: the organization's own. */
	readonly currency = input<string | undefined>(undefined);
	readonly busy = input(false);
	readonly error = input<PayrollError | null>(null);
	readonly save = output<PayrollRunDetails>();
	readonly dismiss = output<void>();

	readonly frequencies = PAYROLL_FREQUENCIES;
	readonly currencies = toSignal(
		inject(PayrollDirectoryService)
			.currencies()
			.pipe(catchError(() => EMPTY)),
		{ initialValue: [] as PayrollChoice[] }
	);
	readonly days = [
		{ name: 'periodStart', label: 'PAYROLL.FIELDS.PERIOD_START' },
		{ name: 'periodEnd', label: 'PAYROLL.FIELDS.PERIOD_END' },
		{ name: 'payDate', label: 'PAYROLL.FIELDS.PAY_DATE' }
	] as const;

	readonly form = signal<PayrollRunDetails>(newDetails());
	/** Set by the first try to save: a form that was just opened does not complain. */
	readonly wasTried = signal(false);

	/** What is wrong, by field: the rules of the API, said before it has to refuse. */
	readonly problems = computed(() => {
		const { periodStart, periodEnd, payDate, currency } = this.form();
		const required = (value: string) => (value ? null : 'PAYROLL.VALIDATION.REQUIRED');
		const notBeforeStart = (day: string, problem: string) =>
			required(day) ?? (periodStart && day < periodStart ? problem : null);
		return {
			periodStart: required(periodStart),
			periodEnd: notBeforeStart(periodEnd, 'PAYROLL.VALIDATION.END_BEFORE_START'),
			payDate: notBeforeStart(payDate, 'PAYROLL.VALIDATION.PAY_BEFORE_START'),
			currency: required(currency)
		};
	});

	constructor() {
		effect(() => {
			const run = this.run();
			if (run) {
				this.form.set(detailsOf(run));
			}
		});
		let suggested = '';
		effect(() => {
			const currency = this.currency() ?? '';
			// The organization may arrive, or change, after the form was opened: its currency never replaces one the
			// user chose.
			if (!untracked(this.run) && untracked(this.form).currency === suggested) {
				this.set({ currency });
			}
			suggested = currency;
		});
	}

	set(change: Partial<PayrollRunDetails>): void {
		this.form.update((form) => ({ ...form, ...change }));
	}

	setDay(name: (typeof this.days)[number]['name'], day: string): void {
		this.set({ [name]: day });
	}

	shownProblem(field: keyof ReturnType<typeof this.problems>): string | null {
		return this.wasTried() ? this.problems()[field] : null;
	}

	submit(): void {
		if (this.busy()) {
			return;
		}
		this.wasTried.set(true);
		if (Object.values(this.problems()).some(Boolean)) {
			return;
		}
		this.save.emit({ ...this.form(), notes: this.form().notes.trim() });
	}
}

/** A new run is for this month and is paid on its last day, until the user says otherwise. */
function newDetails(): PayrollRunDetails {
	const { first, last } = monthOf(new Date());
	return {
		periodStart: first,
		periodEnd: last,
		payDate: last,
		frequency: PayrollFrequencyEnum.MONTHLY,
		currency: '',
		notes: ''
	};
}

function detailsOf(run: IPayrollRun): PayrollRunDetails {
	return {
		periodStart: dayField(run.periodStart),
		periodEnd: dayField(run.periodEnd),
		payDate: dayField(run.payDate),
		frequency: run.frequency,
		currency: run.currency,
		notes: run.notes ?? ''
	};
}
