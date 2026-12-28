import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, Input, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import {
	NbAlertModule,
	NbButtonModule,
	NbCardModule,
	NbDialogRef,
	NbInputModule,
	NbSelectModule,
	NbSpinnerModule,
	NbToggleModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { EMPTY, Observable } from 'rxjs';
import { catchError } from 'rxjs/operators';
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
	SeriesChanges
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
 * What may be done is the API's decision: it refuses, for example, a move that is not ahead of the counter, a restart
 * that is not due and a move of a series that must stay without gaps. Its reason is shown here, what was typed stays,
 * and the series is read again, because its counter may have moved meanwhile. Closes with the stored series.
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

	/** Set by the dialog service. */
	@Input() series!: ISequence;
	@Input() action: SeriesAction = 'edit';

	protected readonly policies = RESET_POLICIES;
	protected readonly digitsMax = DIGITS_MAX;
	protected readonly counterMax = COUNTER_MAX;

	/** How the numbers of the series look (`edit`). */
	readonly configuration = new FormGroup({
		prefix: new FormControl('', { nonNullable: true }),
		padding: new FormControl(0, {
			nonNullable: true,
			validators: [Validators.required, WHOLE_NUMBER, Validators.max(DIGITS_MAX)]
		}),
		step: new FormControl(1, {
			nonNullable: true,
			validators: [Validators.required, WHOLE_NUMBER, Validators.min(1), Validators.max(COUNTER_MAX)]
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
	readonly refusal = signal<string | null>(null);

	/** The series as last read, and when: a restart that fell due in between changes its next number. */
	private readonly stored = signal<{ series: ISequence; at: Date } | null>(null);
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
		if (this.saving()) return false;
		if (this.action === 'advance') return this.target() !== null;
		if (this.action === 'restart') return true;
		return Object.keys(this.changes() ?? {}).length > 0;
	});

	protected get titleKey(): string {
		return TITLE_KEYS[this.action];
	}

	protected get submitKey(): string {
		return SUBMIT_KEYS[this.action];
	}

	ngOnInit(): void {
		this.stored.set({ series: this.series, at: new Date() });
		this.configuration.setValue(configurationOf(this.series));
		this.readForm();
		this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.readForm());
	}

	submit(): void {
		if (!this.canSubmit()) return;
		this.saving.set(true);
		this.refusal.set(null);
		this.request()
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe({
				next: (saved) => this.ref.close(saved),
				error: (error) => {
					this.saving.set(false);
					this.refusal.set(
						refusalOf(error) ?? this.translate.instant('BUSINESS_DOCUMENTS.NUMBERING.SAVE_FAILED')
					);
					this.readAgain();
				}
			});
	}

	cancel(): void {
		this.ref.close();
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

	/** Takes what the form holds; nothing while it is not valid, so that no wrong number is announced. */
	private readForm(): void {
		this.changes.set(this.configuration.valid ? changesOf(this.series, this.configuration.getRawValue()) : null);
		this.target.set(this.counter.valid ? this.counter.value : null);
	}

	private readAgain(): void {
		this.api
			.find(this.series.id!)
			.pipe(
				// The reason of the refusal is what matters; without an answer the numbers stay as they were read before.
				catchError(() => EMPTY),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((series) => this.stored.set({ series, at: new Date() }));
	}
}
