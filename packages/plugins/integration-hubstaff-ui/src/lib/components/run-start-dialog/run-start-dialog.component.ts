import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
	AbstractControl,
	FormControl,
	FormGroup,
	ReactiveFormsModule,
	ValidationErrors,
	Validators
} from '@angular/forms';
import {
	NbAlertModule,
	NbButtonModule,
	NbCardModule,
	NbCheckboxModule,
	NbDialogRef,
	NbInputModule,
	NbSpinnerModule
} from '@nebular/theme';
import { NgSelectModule } from '@ng-select/ng-select';
import { TranslatePipe } from '@ngx-translate/core';
import { finalize } from 'rxjs';
import {
	HUBSTAFF_RUN_MAX_DAYS,
	HubstaffErrorCode,
	HubstaffSyncMode,
	HttpStatus,
	ID,
	IHubstaffOrganization,
	IHubstaffRun,
	IHubstaffRunStartInput,
	IHubstaffSyncState
} from '@gauzy/contracts';
import { HubstaffService } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { continuesFrom, utcDayOf } from '../sync-runs/hubstaff-run.model';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The days offered for a run that needs them: a week, today included. */
const DEFAULT_DAYS = 7;

/** The answers that do not say whether the server started the run: the start is sent again with its key. */
const LOST_ANSWERS: ReadonlySet<number> = new Set([0, 408, 502, 503, 504]);

/** What the dialog closes with: the run it started, or the live run the server named instead of starting another. */
export interface IHubstaffRunStarted {
	run: IHubstaffRun;
	alreadyRunning: boolean;
}

/**
 * Starts a sync run: which Hubstaff organization, which days (at most {@link HUBSTAFF_RUN_MAX_DAYS}; they may be left
 * out when the run continues from the last one) and whether it is a full run.
 *
 * The start carries one key per dialog, so that sending it again after a lost answer starts no second run. The server
 * keeps its answer for the key, a refusal too, so a start that was refused, or one with other values, takes a new key.
 */
@Component({
	selector: 'ngx-hubstaff-run-start-dialog',
	templateUrl: './run-start-dialog.component.html',
	styleUrls: ['./run-start-dialog.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbAlertModule,
		NbButtonModule,
		NbCardModule,
		NbCheckboxModule,
		NbInputModule,
		NbSpinnerModule,
		NgSelectModule,
		ReactiveFormsModule,
		TranslatePipe
	]
})
export class HubstaffRunStartDialogComponent implements OnInit {
	/** Set by the page that opens the dialog. */
	integrationId: ID;
	organizations: IHubstaffOrganization[] = [];
	syncState: IHubstaffSyncState | null = null;

	readonly maxDays = HUBSTAFF_RUN_MAX_DAYS;
	/** The last day that can be asked for: today where the server reads the days, in UTC. */
	readonly today = utcDayOf(new Date());

	readonly starting = signal(false);
	/** The start was refused; `reason` is what the server said, when it said something. */
	readonly refusal = signal<{ reason: string | null } | null>(null);

	readonly form = new FormGroup(
		{
			hubstaffOrganizationId: new FormControl<string | null>(null, Validators.required),
			start: new FormControl('', { nonNullable: true }),
			end: new FormControl('', { nonNullable: true }),
			full: new FormControl(false, { nonNullable: true })
		},
		{ validators: (group) => this.rangeErrorOf(group) }
	);

	private readonly dialogRef = inject<NbDialogRef<HubstaffRunStartDialogComponent>>(NbDialogRef);
	private readonly hubstaff = inject(HubstaffService);
	private readonly destroyRef = inject(DestroyRef);

	/** The last start sent, and the key it was sent with. */
	private sent: { asked: string; key: string } | null = null;
	/** The keys of the starts whose answer is not known. */
	private readonly unanswered = new Set<string>();

	ngOnInit(): void {
		const { hubstaffOrganizationId, full } = this.form.controls;
		hubstaffOrganizationId.valueChanges
			.pipe(takeUntilDestroyed(this.destroyRef))
			.subscribe((organizationId) => this.offerDays(organizationId));

		hubstaffOrganizationId.setValue(this.organizationToOffer());
		if (this.alwaysFull) {
			full.setValue(true);
			full.disable();
		}
	}

	/** The choices of the organization picker, with the id as the runs are asked with. */
	get organizationChoices(): Array<{ id: string; name: string }> {
		return this.organizations.map(({ id, name }) => ({ id: String(id), name }));
	}

	/** Whether every run of the connection is full: it reads everything in the range. Not said while its mode is unknown. */
	get alwaysFull(): boolean {
		return this.syncState?.syncMode === HubstaffSyncMode.RANGE;
	}

	/** The last day read by the run this one may continue from; none when its days are needed. */
	get lastDayRead(): Date | null {
		return continuesFrom(this.syncState, this.form.controls.hubstaffOrganizationId.value);
	}

	/** What is wrong with the days, once the person has been at them. */
	get rangeError(): string | null {
		const { start, end } = this.form.controls;
		const visited = start.touched || end.touched || start.dirty || end.dirty;
		return visited ? ((this.form.errors?.['range'] as string | undefined) ?? null) : null;
	}

	/** Whether the answer of a start is not known, be it an earlier one: the server may have started its run. */
	get mayHaveStarted(): boolean {
		return this.unanswered.size > 0;
	}

	submit(): void {
		this.form.markAllAsTouched();
		if (this.form.invalid || this.starting()) {
			return;
		}
		const input = this.asked();
		const key = this.keyFor(input);
		this.unanswered.add(key);
		this.starting.set(true);
		this.refusal.set(null);
		this.hubstaff
			.startRun(this.integrationId, input, key)
			.pipe(
				finalize(() => this.starting.set(false)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe({
				next: (run) => this.close({ run, alreadyRunning: false }),
				error: (error: HttpErrorResponse) => this.refused(error, key)
			});
	}

	close(started?: IHubstaffRunStarted): void {
		this.dialogRef.close(started);
	}

	private refused(error: HttpErrorResponse, key: string): void {
		const live = liveRunOf(error);
		if (live) {
			this.close({ run: live, alreadyRunning: true });
			return;
		}
		const lost = LOST_ANSWERS.has(error?.status) || error?.error?.code === 'IDEMPOTENCY_IN_PROGRESS';
		if (!lost) {
			this.sent = null;
			this.unanswered.delete(key);
		}
		this.refusal.set({ reason: reasonOf(error) });
	}

	/** The key of a start: the last one's while the same start is sent again, a new one otherwise. */
	private keyFor(input: IHubstaffRunStartInput): string {
		const asked = JSON.stringify(input);
		if (this.sent?.asked !== asked) {
			this.sent = { asked, key: this.hubstaff.newRunKey() };
		}
		return this.sent.key;
	}

	private asked(): IHubstaffRunStartInput {
		const { hubstaffOrganizationId, start, end, full } = this.form.getRawValue();
		return {
			hubstaffOrganizationId: hubstaffOrganizationId as string,
			...(start && end ? { start, end } : {}),
			...(!this.alwaysFull && full ? { full } : {})
		};
	}

	/** The only Hubstaff organization, or the one the last run read; the person picks among several others. */
	private organizationToOffer(): string | null {
		const ids = this.organizationChoices.map(({ id }) => id);
		if (ids.length === 1) {
			return ids[0];
		}
		return ids.find((id) => id === this.syncState?.hubstaffOrganizationId) ?? null;
	}

	/** Offers the last week for a run that needs its days, and none for one that continues, until a person sets them. */
	private offerDays(organizationId: string | null): void {
		const { start, end } = this.form.controls;
		if (start.dirty || end.dirty) {
			return;
		}
		if (continuesFrom(this.syncState, organizationId)) {
			this.form.patchValue({ start: '', end: '' });
			return;
		}
		const first = new Date(Date.parse(`${this.today}T00:00:00Z`) - (DEFAULT_DAYS - 1) * DAY_MS);
		this.form.patchValue({ start: utcDayOf(first), end: this.today });
	}

	/** What the server would refuse the days for, or null. */
	private rangeErrorOf(group: AbstractControl): ValidationErrors | null {
		const { hubstaffOrganizationId, start, end } = group.value as Record<string, string | null>;
		if (!start && !end && continuesFrom(this.syncState, hubstaffOrganizationId ?? null)) {
			return null;
		}
		if (!start || !end) {
			return { range: 'REQUIRED' };
		}
		const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS + 1;
		if (Number.isNaN(days)) {
			return { range: 'REQUIRED' };
		}
		if (days < 1) {
			return { range: 'ORDER' };
		}
		return days > HUBSTAFF_RUN_MAX_DAYS ? { range: 'TOO_LONG' } : null;
	}
}

/** The live run a refused start names, when the connection has one. */
function liveRunOf(error: HttpErrorResponse): IHubstaffRun | null {
	const { code, run } = (error?.error ?? {}) as { code?: string; run?: IHubstaffRun };
	return error?.status === HttpStatus.CONFLICT && code === HubstaffErrorCode.SYNC_IN_PROGRESS && run?.id ? run : null;
}

/** What the server said of a refused start, when it said something a person can read. */
function reasonOf(error: HttpErrorResponse): string | null {
	const message = (error?.error as { message?: unknown } | null | undefined)?.message;
	const text = Array.isArray(message) ? message.filter((part) => typeof part === 'string').join('. ') : message;
	return typeof text === 'string' && text.trim() ? text.trim() : null;
}
