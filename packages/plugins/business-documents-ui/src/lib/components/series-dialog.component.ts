import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	DOCUMENT,
	inject,
	Input,
	OnInit,
	signal,
	viewChild
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import {
	NbAlertModule,
	NbButtonModule,
	NbCardModule,
	NbDialogRef,
	NbInputModule,
	NbSelectComponent,
	NbSelectModule,
	NbSpinnerModule,
	NbToggleModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { EMPTY, fromEvent, Observable } from 'rxjs';
import { catchError, filter, finalize } from 'rxjs/operators';
import { type ISequence, SequenceResetPolicy } from '@gauzy/contracts';
import {
	changesOf,
	configurationOf,
	COUNTER_MAX,
	DIGITS_MAX,
	formatNumber,
	nextValueOf,
	refusalOf,
	RESET_POLICIES,
	SeriesChanges,
	SeriesConfiguration
} from '../numbering.helpers';
import { NumberingApiService } from '../services/numbering-api.service';

/** What a person does to a series. */
export type SeriesAction = 'edit' | 'advance' | 'restart';

const WHOLE_NUMBER = Validators.pattern(/^\d+$/);

const TITLE_KEYS: Readonly<Record<SeriesAction, string>> = {
	edit: 'BUSINESS_DOCUMENTS.NUMBERING.EDIT_TITLE',
	advance: 'BUSINESS_DOCUMENTS.NUMBERING.ADVANCE_TITLE',
	restart: 'BUSINESS_DOCUMENTS.NUMBERING.RESTART_TITLE'
};

const SUBMIT_KEYS: Readonly<Record<SeriesAction, string>> = {
	edit: 'BUTTONS.SAVE',
	advance: 'BUSINESS_DOCUMENTS.NUMBERING.ADVANCE',
	restart: 'BUSINESS_DOCUMENTS.NUMBERING.RESTART'
};

/**
 * Changes one number series: edits how its numbers look, moves its counter forward, or restarts it. Every action shows
 * the number the next document gets now and the one it gets afterwards, before it is saved.
 *
 * The series is read again as the dialog opens: the list it comes from may be old, and the counter moves with every
 * document. Nothing can be saved until that read has succeeded, so that nobody agrees to a number that is out of date.
 *
 * What may be done is the API's decision: it refuses, for example, a move that is not ahead of the counter, a restart
 * that is not due and whatever the feature that owns the series forbids. Its reason is shown here, what was typed stays,
 * and the series is read once more. Closes with the stored series; Cancel and Escape wait for a write under way.
 */
@Component({
	selector: 'ngx-numbering-series-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbAlertModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		NbSpinnerModule,
		NbToggleModule,
		ReactiveFormsModule,
		TranslatePipe
	],
	templateUrl: './series-dialog.component.html',
	styleUrl: './series-dialog.component.scss'
})
export class SeriesDialogComponent implements OnInit {
	private readonly api = inject(NumberingApiService);
	private readonly translate = inject(TranslateService);
	private readonly ref = inject(NbDialogRef) as NbDialogRef<SeriesDialogComponent>;
	private readonly destroyRef = inject(DestroyRef);

	/** The list of restart settings (`edit`). */
	private readonly restarts = viewChild(NbSelectComponent);

	/** Set by the dialog service. */
	@Input() series!: ISequence;
	@Input() action: SeriesAction = 'edit';

	protected readonly policies = RESET_POLICIES;
	protected readonly digitsMax = DIGITS_MAX;
	protected readonly counterMax = COUNTER_MAX;

	/** The series as last read, and when: a restart that fell due in between changes its next number. */
	private readonly stored = signal<{ series: ISequence; at: Date } | null>(null);

	/** How the numbers of the series look (`edit`). */
	readonly configuration = new FormGroup({
		prefix: new FormControl('', { nonNullable: true }),
		padding: new FormControl(0, {
			nonNullable: true,
			validators: [Validators.required, WHOLE_NUMBER, Validators.max(DIGITS_MAX)]
		}),
		step: new FormControl(1, {
			nonNullable: true,
			validators: [
				Validators.required,
				WHOLE_NUMBER,
				Validators.min(1),
				Validators.max(COUNTER_MAX),
				({ value }) => (this.fitsCounter(value) ? null : { counter: true })
			]
		}),
		resetPolicy: new FormControl(SequenceResetPolicy.NEVER, { nonNullable: true }),
		description: new FormControl('', { nonNullable: true }),
		isActive: new FormControl(true, { nonNullable: true })
	});

	/**
	 * The value the counter moves to (`advance`). Only its shape is checked here: whether it is ahead of the counter is for
	 * the API to say, because the counter moves with every document.
	 */
	readonly counter = new FormControl<number | null>(null, [
		Validators.required,
		WHOLE_NUMBER,
		Validators.min(1),
		Validators.max(COUNTER_MAX)
	]);

	readonly form = new FormGroup({ configuration: this.configuration, counter: this.counter });

	readonly saving = signal(false);
	/** Whether the series is being read, so the numbers shown may still change. */
	readonly reading = signal(true);
	/** Whether that read failed, so the numbers shown may be old. */
	readonly readFailed = signal(false);
	readonly refusal = signal<string | null>(null);

	/** What the form changes and the value it moves the counter to; `null` while the form is not valid. */
	private readonly changes = signal<SeriesChanges | null>(null);
	private readonly target = signal<number | null>(null);

	/** What the next document gets if nothing is saved; for a restart, where the counter stands. */
	readonly now = computed(() => {
		const { series, at } = this.stored()!;
		return formatNumber(series, this.action === 'restart' ? series.nextValue : nextValueOf(series, at));
	});

	/** The series as it is after saving. */
	private readonly saved = computed<ISequence>(() => ({ ...this.stored()!.series, ...this.changes() }));

	/** Whether the series numbers no document after saving. */
	readonly isOffAfterwards = computed(() => this.saved().isActive === false);

	/** The first two numbers after saving, or `null` while there are none to show. */
	readonly afterwards = computed<{ next: string; then: string } | null>(() => {
		const value = this.valueAfterwards();
		if (value === null) return null;
		const series = this.saved();
		return { next: formatNumber(series, value), then: formatNumber(series, value + (series.step ?? 1)) };
	});

	readonly canSubmit = computed(() => {
		if (this.saving() || this.reading() || this.readFailed()) return false;
		if (this.action === 'advance') return this.target() !== null;
		if (this.action === 'restart') return true;
		return Object.keys(this.changes() ?? {}).length > 0;
	});

	constructor() {
		// Escape closes the list of restart settings while that is open, and otherwise the dialog, through `cancel` (the
		// page opens it without Nebular's own closing). Captured, because the list closes as soon as the key reaches it.
		fromEvent<KeyboardEvent>(inject(DOCUMENT), 'keydown', { capture: true })
			.pipe(
				filter(({ key, repeat }) => key === 'Escape' && !repeat && !this.restarts()?.isOpen),
				takeUntilDestroyed()
			)
			.subscribe(() => this.cancel());
	}

	protected get titleKey(): string {
		return TITLE_KEYS[this.action];
	}

	protected get submitKey(): string {
		return SUBMIT_KEYS[this.action];
	}

	ngOnInit(): void {
		this.take(this.series);
		this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.readForm());
		this.readAgain();
	}

	submit(): void {
		if (!this.canSubmit()) return;
		const request = this.request();
		this.saving.set(true);
		this.refusal.set(null);
		// What is typed from here on would be lost when the dialog closes.
		this.form.disable({ emitEvent: false });
		request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
			next: (saved) => this.ref.close(saved),
			error: (error) => {
				this.saving.set(false);
				this.form.enable({ emitEvent: false });
				this.refusal.set(
					refusalOf(error) ?? this.translate.instant('BUSINESS_DOCUMENTS.NUMBERING.SAVE_FAILED')
				);
				this.readAgain();
			}
		});
	}

	cancel(): void {
		if (!this.saving()) this.ref.close();
	}

	private request(): Observable<ISequence> {
		const id = this.series.id!;
		switch (this.action) {
			case 'advance':
				return this.api.advance(id, this.target()!);
			case 'restart':
				return this.api.restart(id);
			default:
				return this.api.update(id, this.changes()!);
		}
	}

	private valueAfterwards(): number | null {
		if (this.action === 'restart') return 1;
		if (this.action === 'advance') return this.target();
		return this.changes() ? nextValueOf(this.saved(), this.stored()!.at) : null;
	}

	/** Takes the series as it is stored now: its numbers, and every setting nobody has edited in this dialog. */
	private take(series: ISequence): void {
		this.stored.set({ series, at: new Date() });
		const configuration = configurationOf(series);
		for (const member of Object.keys(configuration) as (keyof SeriesConfiguration)[]) {
			const control: AbstractControl = this.configuration.controls[member];
			if (control.pristine) control.setValue(configuration[member], { emitEvent: false });
		}
		// Whether a typed step fits depends on the counter, which may have moved.
		this.configuration.controls.step.updateValueAndValidity({ emitEvent: false });
		this.readForm();
	}

	/**
	 * Whether the counter holds the value the next document moves it to. The API does not check that when it stores a
	 * step, and could then number nothing. The step a series already has stays, so that its other settings can be saved.
	 */
	private fitsCounter(step: number): boolean {
		const series = this.stored()?.series;
		return !series || step === (series.step ?? 1) || series.nextValue + step <= COUNTER_MAX;
	}

	/** Takes what the form holds; nothing while it is not valid, so that no wrong number is announced. */
	private readForm(): void {
		const { series } = this.stored()!;
		this.changes.set(this.configuration.valid ? changesOf(series, this.configuration.getRawValue()) : null);
		this.target.set(this.counter.valid ? this.counter.value : null);
	}

	protected readAgain(): void {
		this.reading.set(true);
		this.readFailed.set(false);
		this.api
			.find(this.series.id!)
			.pipe(
				// Without an answer the numbers stay as they were read before, and the dialog says so.
				catchError(() => {
					this.readFailed.set(true);
					return EMPTY;
				}),
				finalize(() => this.reading.set(false)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((series) => this.take(series));
	}
}
