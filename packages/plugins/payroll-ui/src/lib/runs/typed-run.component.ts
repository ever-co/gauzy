import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbDialogService, NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { combineLatest, EMPTY, forkJoin, merge, Observable, of, Subject } from 'rxjs';
import { catchError, distinctUntilChanged, map, switchMap, tap } from 'rxjs/operators';
import { ID, IPayrollItem, IPayrollRun, IPayrollSummary, PayrollRunStatusEnum } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import {
	PAYROLL_DIALOG_OPTIONS,
	PayrollActionContext,
	PayrollActionDialogComponent,
	PayrollActionResult
} from '../components/payroll-action-dialog.component';
import { PayrollLoadStateComponent } from '../components/payroll-load-state.component';
import { formatMoney, PayrollMoneyPipe, PayrollQuantityPipe } from '../components/payroll-money.pipe';
import { PayrollStatusComponent } from '../components/payroll-status.component';
import { PayrollSumComponent } from '../components/payroll-sum.component';
import { PAYROLL_RUNS_LINK } from '../payroll-ui.constants';
import {
	inNameOrder,
	linesInOrder,
	PayrollError,
	payrollError,
	PayrollRunStep,
	PayrollView,
	runActions,
	signedAmount,
	viewOfLoadError
} from '../payroll-ui.helpers';
import { PayrollPerson, PayrollRunDetails } from '../payroll-ui.types';
import { PayrollContextService, PayrollScope } from '../services/payroll-context.service';
import { PayrollDirectoryService } from '../services/payroll-directory.service';
import { PayrollRunApiService } from '../services/payroll-run-api.service';
import { RunDetailsFormComponent } from './run-details-form.component';
import { RunLineDialogComponent, RunLineDialogContext } from './run-line-dialog.component';

/** The words of each step, under `PAYROLL.ACTIONS`, `PAYROLL.CONFIRM` and `PAYROLL.TOAST`. */
const STEPS: Record<PayrollRunStep, { key: string; danger?: boolean }> = {
	submit: { key: 'SUBMIT' },
	approve: { key: 'APPROVE' },
	process: { key: 'PROCESS' },
	cancel: { key: 'CANCEL', danger: true }
};

/** What a run in this status waits for, said above it. A draft needs no words. */
const NOTICES: Partial<Record<PayrollRunStatusEnum, string>> = {
	[PayrollRunStatusEnum.PENDING_APPROVAL]: 'PAYROLL.NOTICE.PENDING_APPROVAL',
	[PayrollRunStatusEnum.APPROVED]: 'PAYROLL.NOTICE.APPROVED',
	[PayrollRunStatusEnum.PROCESSING]: 'PAYROLL.NOTICE.PROCESSING',
	[PayrollRunStatusEnum.CANCELLED]: 'PAYROLL.NOTICE.CANCELLED'
};

/**
 * One pay run whose lines are typed in: `/pages/payroll/runs/new` writes its details, `/pages/payroll/runs/:id` shows
 * the run with its lines, what each employee takes home, and the steps open to the user in its status.
 */
@Component({
	selector: 'ngx-typed-run',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		PayrollLoadStateComponent,
		PayrollMoneyPipe,
		PayrollQuantityPipe,
		PayrollStatusComponent,
		PayrollSumComponent,
		RouterLink,
		RunDetailsFormComponent,
		TranslatePipe
	],
	templateUrl: './typed-run.component.html',
	styleUrl: '../payroll-ui.scss'
})
export class TypedRunComponent implements OnInit {
	private readonly api = inject(PayrollRunApiService);
	private readonly directory = inject(PayrollDirectoryService);
	private readonly context = inject(PayrollContextService);
	private readonly dialogs = inject(NbDialogService);
	private readonly toastr = inject(ToastrService);
	private readonly store = inject(Store);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = PAYROLL_RUNS_LINK;
	readonly dayShown = dueDateShown;
	readonly signed = signedAmount;

	readonly scope = signal<PayrollScope | null>(null);
	readonly isNew = signal(false);
	readonly view = signal<PayrollView>('loading');
	readonly run = signal<IPayrollRun | null>(null);
	/** Whether the details of the draft are open for editing. */
	readonly isEditing = signal(false);
	/** The state of saving the details. */
	readonly busy = signal(false);
	readonly error = signal<PayrollError | null>(null);

	/** Everyone a line may name, also who was deleted since. */
	readonly people = signal<PayrollPerson[]>([]);
	/** The names could not be read: the user may work with pay runs but not see the employees. */
	readonly areNamesMissing = signal(false);
	private readonly pay = signal<IPayrollSummary[]>([]);
	private readonly names = computed(() => new Map(this.people().map(({ value, label }) => [value, label])));

	readonly actions = computed(() => {
		const run = this.run();
		return run ? runActions(run.status, this.context.can) : null;
	});
	readonly notice = computed(() => NOTICES[this.run()?.status as PayrollRunStatusEnum]);
	readonly lines = computed(() => linesInOrder(this.run()?.items ?? [], this.names()));
	readonly summary = computed(() =>
		inNameOrder(this.pay().map((pay) => ({ pay, name: this.names().get(pay.employeeId) ?? null })))
	);
	/** Whether a line says how its amount came about, so the columns that would be empty stay away. */
	readonly hasUnits = computed(() => this.lines().some(({ line }) => isSet(line.quantity) || isSet(line.unitPrice)));

	private readonly reload$ = new Subject<void>();

	ngOnInit(): void {
		const id$ = this.route.paramMap.pipe(
			map((params) => params.get('id')),
			distinctUntilChanged()
		);
		combineLatest([this.context.scope$, id$])
			.pipe(
				tap(([scope, id]) => this.open(scope, id)),
				switchMap(([scope, id]) => (id ? merge(this.readPeople(scope), this.readRun(scope, id)) : EMPTY)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((show) => show());
	}

	reload(): void {
		if (this.view() !== 'ready') {
			this.view.set('loading');
		}
		this.reload$.next();
	}

	hasUnitPrice(line: IPayrollItem): boolean {
		return isSet(line.unitPrice);
	}

	/** Said only where it matters: a deduction is not taxed in any case. */
	isUntaxed(line: IPayrollItem): boolean {
		return line.taxable === false && signedAmount(line) >= 0;
	}

	/** Writes the details of the new run, or those of the draft that is being edited. */
	save(details: PayrollRunDetails): void {
		const scope = this.scope();
		const run = this.run();
		if (!scope || this.busy()) {
			return;
		}
		const { organizationId } = scope;
		// Another organization can be selected meanwhile: the page then shows something else.
		const isLeft = () => this.scope() !== scope;
		this.busy.set(true);
		this.error.set(null);
		(run ? this.api.updateRun(organizationId, run.id, details) : this.api.createRun(organizationId, details))
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: (saved) => {
					this.toastr.success(run ? 'PAYROLL.TOAST.SAVED' : 'PAYROLL.TOAST.CREATED');
					if (isLeft()) {
						return;
					}
					this.busy.set(false);
					if (run) {
						this.isEditing.set(false);
						this.reload();
					} else {
						void this.router.navigate([PAYROLL_RUNS_LINK, saved.id], { replaceUrl: true });
					}
				},
				error: (error: unknown) => {
					if (isLeft()) {
						return;
					}
					this.busy.set(false);
					this.error.set(payrollError(error));
				}
			});
	}

	/** Leaves the details as they were: back to the run, or to the list when there is none yet. */
	leave(): void {
		this.error.set(null);
		this.isEditing.set(false);
		if (this.isNew()) {
			void this.router.navigateByUrl(PAYROLL_RUNS_LINK);
		}
	}

	take(step: PayrollRunStep): void {
		const run = this.run();
		const organizationId = this.scope()?.organizationId;
		if (!run || !organizationId) {
			return;
		}
		const { key, danger } = STEPS[step];
		const isEmpty = step === 'submit' && !run.items?.length;
		this.ask({
			text: `PAYROLL.CONFIRM.${key}${isEmpty ? '_EMPTY' : ''}`,
			params: { net: this.money(run.totalNet, run) },
			confirm: `PAYROLL.ACTIONS.${key}`,
			danger,
			run: () => this.api.stepRun(organizationId, run.id, step)
		}).subscribe(() => {
			this.isEditing.set(false);
			this.toastr.success(`PAYROLL.TOAST.${key}`);
			this.reload();
		});
	}

	/** Opens the dialog that adds a line, or changes the given one. */
	openLine(line?: IPayrollItem): void {
		const run = this.run();
		const organizationId = this.scope()?.organizationId;
		if (!run || !organizationId) {
			return;
		}
		const context: RunLineDialogContext = {
			line,
			// The API pays nobody who was deleted; a line that did before still shows whom.
			people: computed(() =>
				this.people().filter(({ value, isDeleted }) => !isDeleted || value === line?.employeeId)
			),
			save: (input) =>
				line
					? this.api.updateLine(organizationId, run.id, line.id, input)
					: this.api.addLine(organizationId, run.id, input)
		};
		this.dialogs
			.open(RunLineDialogComponent, { ...PAYROLL_DIALOG_OPTIONS, context: { context } })
			.onClose.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe((result: PayrollActionResult) => {
				if (result) {
					this.reload();
				}
				if (result === 'done') {
					this.toastr.success('PAYROLL.TOAST.LINE_SAVED');
				}
			});
	}

	removeLine(line: IPayrollItem): void {
		const run = this.run();
		const organizationId = this.scope()?.organizationId;
		if (!run || !organizationId) {
			return;
		}
		this.ask({
			text: 'PAYROLL.CONFIRM.REMOVE_LINE',
			params: { amount: this.money(line.amount, run) },
			confirm: 'PAYROLL.ACTIONS.REMOVE',
			danger: true,
			run: () => this.api.removeLine(organizationId, run.id, line.id)
		}).subscribe(() => {
			this.toastr.success('PAYROLL.TOAST.LINE_REMOVED');
			this.reload();
		});
	}

	/** Forgets what belonged to another run or organization. */
	private open(scope: PayrollScope, id: ID | null): void {
		this.scope.set(scope);
		this.isNew.set(!id);
		this.run.set(null);
		this.pay.set([]);
		this.people.set([]);
		this.areNamesMissing.set(false);
		this.isEditing.set(false);
		this.busy.set(false);
		this.error.set(null);
		this.view.set('loading');
	}

	/** The run with what each employee takes home, now and after every change. The old state stays until the new is here. */
	private readRun({ organizationId }: PayrollScope, id: ID): Observable<() => void> {
		return merge(of(undefined), this.reload$).pipe(
			switchMap(() =>
				forkJoin([this.api.run(organizationId, id), this.api.summary(organizationId, id)]).pipe(
					map(([run, pay]) => () => {
						this.run.set(run);
						this.pay.set(pay);
						this.view.set('ready');
					}),
					catchError((error: unknown) =>
						of(() => {
							const view = viewOfLoadError(error);
							if (view !== 'error') {
								this.run.set(null);
							}
							// A run that could not be read again stays, with what is being typed into its details.
							this.view.set(view);
						})
					)
				)
			)
		);
	}

	private readPeople(scope: PayrollScope): Observable<() => void> {
		return this.directory.people(scope).pipe(
			map((people) => () => this.people.set(people)),
			// The amounts are still worth reading.
			catchError(() => of(() => this.areNamesMissing.set(true)))
		);
	}

	private money(value: number, run: IPayrollRun): string {
		return formatMoney(value, run.currency, this.store.preferredLanguage || 'en');
	}

	/** Opens the confirmation; emits once the step was taken. A refused step shows the run as it is now. */
	private ask(context: PayrollActionContext): Observable<void> {
		return this.dialogs
			.open(PayrollActionDialogComponent, { ...PAYROLL_DIALOG_OPTIONS, context: { context } })
			.onClose.pipe(
				takeUntilDestroyed(this.destroyRef),
				switchMap((result: PayrollActionResult) => {
					if (result === 'refused') {
						this.reload();
					}
					return result === 'done' ? of(undefined) : EMPTY;
				})
			);
	}
}

function isSet(value: number | null | undefined): boolean {
	return value !== null && value !== undefined;
}
