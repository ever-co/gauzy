import {
	afterNextRender,
	ChangeDetectionStrategy,
	Component,
	computed,
	ElementRef,
	inject,
	Injector,
	OnInit,
	type Signal,
	signal
} from '@angular/core';
import {
	NbButtonModule,
	NbCardModule,
	NbCheckboxModule,
	NbDialogRef,
	NbInputModule,
	NbSelectModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { ID, IPayrollItem, PayrollItemCategoryEnum, PayrollItemTypeEnum } from '@gauzy/contracts';
import { focusFirstField } from '../components/focus-first-field';
import { PayrollActionResult } from '../components/payroll-action-dialog.component';
import { PayrollErrorComponent } from '../components/payroll-error.component';
import { PayrollPickerComponent } from '../components/payroll-picker.component';
import {
	AMOUNT_DIGITS,
	amountOf,
	categoryOf,
	parseAmount,
	PayrollError,
	payrollError,
	QUANTITY_DIGITS,
	typedAmount
} from '../payroll-ui.helpers';
import {
	DEDUCTION_TYPES,
	EARNING_TYPES,
	PAYROLL_CATEGORIES,
	PayrollChoice,
	PayrollLineInput
} from '../payroll-ui.types';

export interface RunLineDialogContext {
	/** The line to change; none to add one. */
	line?: IPayrollItem;
	people: Signal<PayrollChoice[]>;
	save: (line: PayrollLineInput) => Observable<unknown>;
}

interface LineForm {
	employeeId: ID | null;
	type: PayrollItemTypeEnum;
	category: PayrollItemCategoryEnum;
	quantity: string;
	unitPrice: string;
	amount: string;
	description: string;
	taxable: boolean;
}

const NEW_LINE: LineForm = {
	employeeId: null,
	type: PayrollItemTypeEnum.BASIC_SALARY,
	category: PayrollItemCategoryEnum.EARNING,
	quantity: '',
	unitPrice: '',
	amount: '',
	description: '',
	taxable: true
};

/**
 * Adds a line to a draft, one after another if the user has more of them, or changes one. The amount is what counts:
 * a quantity and a unit price only say where it comes from, and fill it in while they are typed.
 */
@Component({
	selector: 'ngx-run-line-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { '(document:keyup.escape)': 'dismiss()' },
	imports: [
		NbButtonModule,
		NbCardModule,
		NbCheckboxModule,
		NbInputModule,
		NbSelectModule,
		PayrollErrorComponent,
		PayrollPickerComponent,
		TranslatePipe
	],
	templateUrl: './run-line-dialog.component.html',
	styleUrl: '../payroll-ui.scss'
})
export class RunLineDialogComponent implements OnInit {
	private readonly ref = inject<NbDialogRef<RunLineDialogComponent>>(NbDialogRef);
	private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly injector = inject(Injector);

	/** Set by `NbDialogService.open(…, { context })`. */
	context!: RunLineDialogContext;

	readonly earningTypes = EARNING_TYPES;
	readonly deductionTypes = DEDUCTION_TYPES;
	readonly categories = PAYROLL_CATEGORIES;
	readonly numbers = [
		{ name: 'quantity', label: 'PAYROLL.FIELDS.QUANTITY' },
		{ name: 'unitPrice', label: 'PAYROLL.FIELDS.UNIT_PRICE' },
		{ name: 'amount', label: 'PAYROLL.FIELDS.AMOUNT' }
	] as const;

	readonly form = signal<LineForm>(NEW_LINE);
	readonly isEarning = computed(() => this.form().category === PayrollItemCategoryEnum.EARNING);
	readonly wasTried = signal(false);
	readonly busy = signal(false);
	/** Lines this dialog has added so far. */
	readonly saved = signal(0);
	readonly error = signal<PayrollError | null>(null);

	readonly problems = computed(() => {
		const { employeeId, quantity, unitPrice, amount } = this.form();
		const number = (text: string, digits: number, problem: string, isNeeded: boolean) => {
			if (!text.trim()) {
				return isNeeded ? 'PAYROLL.VALIDATION.REQUIRED' : null;
			}
			return parseAmount(text, digits) === null ? problem : null;
		};
		// The API keeps the quantity and the unit price of a line that a change leaves out: once given, they can be
		// corrected but not taken away, and an emptied field must not look saved.
		const line = this.context.line;
		// The person of an old line may be gone; its other members can still be corrected.
		const needsEmployee = !line || !!line.employeeId;
		return {
			employeeId: employeeId || !needsEmployee ? null : 'PAYROLL.VALIDATION.REQUIRED',
			quantity: number(quantity, QUANTITY_DIGITS, 'PAYROLL.VALIDATION.QUANTITY', !!typedAmount(line?.quantity)),
			unitPrice: number(unitPrice, AMOUNT_DIGITS, 'PAYROLL.VALIDATION.AMOUNT', !!typedAmount(line?.unitPrice)),
			amount: number(amount, AMOUNT_DIGITS, 'PAYROLL.VALIDATION.AMOUNT', true)
		};
	});

	constructor() {
		focusFirstField();
	}

	ngOnInit(): void {
		const line = this.context.line;
		if (line) {
			this.form.set({
				employeeId: line.employeeId ?? null,
				type: line.type,
				category: line.category,
				quantity: typedAmount(line.quantity),
				unitPrice: typedAmount(line.unitPrice),
				amount: typedAmount(line.amount),
				description: line.description ?? '',
				taxable: line.taxable
			});
		}
	}

	set(change: Partial<LineForm>): void {
		this.form.update((form) => ({ ...form, ...change }));
	}

	chooseType(type: PayrollItemTypeEnum): void {
		this.set({ type, category: categoryOf(type) });
	}

	/** Takes a number as it is typed. A quantity with a unit price fills in the amount. */
	type(field: 'quantity' | 'unitPrice' | 'amount', text: string): void {
		this.set({ [field]: text });
		if (field === 'amount') {
			return;
		}
		const quantity = parseAmount(this.form().quantity, QUANTITY_DIGITS);
		const unitPrice = parseAmount(this.form().unitPrice, AMOUNT_DIGITS);
		if (quantity !== null && unitPrice !== null) {
			this.set({ amount: typedAmount(amountOf(quantity, unitPrice)) });
		}
	}

	shownProblem(field: keyof ReturnType<typeof this.problems>): string | null {
		return this.wasTried() ? this.problems()[field] : null;
	}

	/** Saves the line, and closes or goes on with the next line of the same person. */
	submit(isMoreToCome: boolean): void {
		if (this.busy()) {
			return;
		}
		this.wasTried.set(true);
		if (Object.values(this.problems()).some(Boolean)) {
			return;
		}
		this.busy.set(true);
		this.error.set(null);
		this.context.save(this.input()).subscribe({
			next: () => {
				if (!isMoreToCome) {
					this.ref.close('done' satisfies PayrollActionResult);
					return;
				}
				this.busy.set(false);
				this.wasTried.set(false);
				this.saved.update((saved) => saved + 1);
				this.form.set({ ...NEW_LINE, employeeId: this.form().employeeId });
				// Once the fields take input again.
				afterNextRender(() => this.element.nativeElement.querySelector<HTMLElement>('input')?.focus(), {
					injector: this.injector
				});
			},
			error: (error: unknown) => {
				this.busy.set(false);
				this.error.set(payrollError(error));
			}
		});
	}

	dismiss(): void {
		if (this.busy()) {
			return;
		}
		const result: PayrollActionResult = this.saved() ? 'done' : this.error() ? 'refused' : undefined;
		this.ref.close(result);
	}

	private input(): PayrollLineInput {
		const { employeeId, type, category, quantity, unitPrice, amount, description, taxable } = this.form();
		const line = this.context.line;
		const text = description.trim();
		return {
			...(employeeId ? { employeeId } : {}),
			type,
			category,
			amount: parseAmount(amount) as number,
			...numberMember('quantity', parseAmount(quantity, QUANTITY_DIGITS)),
			...numberMember('unitPrice', parseAmount(unitPrice)),
			// The description of a line can be taken away; the API keeps what a change does not name.
			...(text || line?.description ? { description: text } : {}),
			...(category === PayrollItemCategoryEnum.EARNING ? { taxable } : {})
		};
	}
}

function numberMember(name: 'quantity' | 'unitPrice', value: number | null): PayrollLineInput {
	return value === null ? {} : { [name]: value };
}
