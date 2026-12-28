import { HttpErrorResponse } from '@angular/common/http';
import {
	ChangeDetectionStrategy,
	Component,
	computed,
	DestroyRef,
	effect,
	ElementRef,
	inject,
	input,
	OnDestroy,
	output,
	signal,
	untracked
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NbButtonModule, NbIconModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { NgxPermissionsModule } from 'ngx-permissions';
import { catchError, exhaustMap, filter, finalize, map, of, Subscription, timeout, timer } from 'rxjs';
import { HttpStatus, ID, IHubstaffOrganization, IHubstaffRun } from '@gauzy/contracts';
import { ErrorHandlingService, HubstaffService } from '@gauzy/ui-core/core';
import { DateFormatPipe, DateTimeFormatPipe } from '@gauzy/ui-core/shared';
import {
	countsOf,
	HUBSTAFF_RUN_POLL_MS,
	HUBSTAFF_RUN_READ_FAILURES,
	HUBSTAFF_RUN_READ_TIMEOUT_MS,
	isLiveRun,
	issueCountOf,
	issueKindKeyOf,
	issueReasonKeyOf,
	localDayOf,
	statusKeyOf,
	stoppedAtKeyOf,
	toneOf
} from './hubstaff-run.model';

/** A read of a run refused for good: the run is gone, or not the reader's any more. */
const REFUSED_FOR_GOOD: ReadonlySet<number> = new Set([
	HttpStatus.UNAUTHORIZED,
	HttpStatus.FORBIDDEN,
	HttpStatus.NOT_FOUND
]);

/**
 * The sync runs of a Hubstaff connection, newest first, a page at a time: when each started, the days it reads, where
 * it is or how it ended, what it imported and the records it left, with the reasons. A live run can be canceled by a
 * user who may edit integrations.
 *
 * A connection has one live run at most. It is read again every {@link HUBSTAFF_RUN_POLL_MS} until it ends or the panel
 * is closed, one read at a time; a failed read does not stop that, a refusal for good does.
 */
@Component({
	selector: 'ngx-hubstaff-sync-runs',
	templateUrl: './sync-runs.component.html',
	styleUrls: ['./sync-runs.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		DateTimeFormatPipe,
		NbButtonModule,
		NbIconModule,
		NbSpinnerModule,
		NgxPermissionsModule,
		TranslatePipe
	]
})
export class HubstaffSyncRunsComponent implements OnDestroy {
	/** The connection. */
	readonly integrationId = input.required<ID>();
	/** The connection's Hubstaff organizations, to name the one a run read. */
	readonly organizations = input<IHubstaffOrganization[]>([]);

	/** A run shown here as live has ended. */
	readonly ended = output<IHubstaffRun>();

	readonly runs = signal<IHubstaffRun[]>([]);
	readonly nextCursor = signal<string | null>(null);
	readonly loading = signal(false);
	readonly loadingMore = signal(false);
	/** The list could not be read. */
	readonly loadFailed = signal(false);
	/** The live run could not be read for a while. */
	readonly progressLost = signal(false);
	/** The runs a person asked to cancel, until they end. */
	readonly canceling = signal<ReadonlySet<ID>>(new Set());
	/** The runs whose records left are shown. */
	readonly opened = signal<ReadonlySet<ID>>(new Set());

	/** The run that is live, or was while the panel is open. */
	private readonly followed = signal<ID | null>(null);

	/** Whether a run of the connection is live. */
	readonly hasLiveRun = computed(() => this.runs().some(isLiveRun));

	/** What screen readers are told: where the followed run is, and how it ended. */
	readonly announced = computed(() => {
		const run = this.runs().find(({ id }) => id === this.followed());
		return run ? this.statusKey(run) : null;
	});

	/**
	 * Stable permission array for `*ngxPermissionsOnly`: a new array on every change detection makes it validate again
	 * without end.
	 */
	readonly permGateIntegrationEdit = Object.freeze(['INTEGRATION_EDIT']) as string[];

	readonly countsOf = countsOf;
	readonly isLive = isLiveRun;
	readonly issueCountOf = issueCountOf;
	readonly issueKindKeyOf = issueKindKeyOf;
	readonly issueReasonKeyOf = issueReasonKeyOf;
	readonly localDayOf = localDayOf;
	readonly stoppedAtKeyOf = stoppedAtKeyOf;
	readonly toneOf = toneOf;

	private readonly hubstaff = inject(HubstaffService);
	private readonly errors = inject(ErrorHandlingService);
	private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
	private readonly destroyRef = inject(DestroyRef);

	private reading?: Subscription;
	private readingMore?: Subscription;
	private polling?: Subscription;
	private polledId: ID | null = null;

	constructor() {
		// Another connection: its runs, and none of the one before
		effect(() => {
			this.integrationId();
			untracked(() => this.reset());
		});
	}

	ngOnDestroy(): void {
		this.reading?.unsubscribe();
		this.stopPolling();
	}

	/** Reads the newest runs again; the ones shown stay until the answer. */
	reload(): void {
		this.reading?.unsubscribe();
		this.loading.set(true);
		this.loadFailed.set(false);
		const asked = this.runs();
		this.reading = this.hubstaff
			.getRuns(this.integrationId())
			.pipe(finalize(() => this.loading.set(false)))
			.subscribe({
				next: ({ items, nextCursor }) => {
					const before = this.runs();
					const runs = items.map((run) => this.newerOf(run, asked));
					this.runs.set(runs);
					this.nextCursor.set(nextCursor ?? null);
					this.followLive();
					this.tellEnded(before, runs);
				},
				error: () => this.loadFailed.set(true)
			});
	}

	/** Lists the runs before the last one shown. */
	loadMore(): void {
		const cursor = this.nextCursor();
		if (!cursor || this.loadingMore()) {
			return;
		}
		this.loadingMore.set(true);
		this.readingMore = this.hubstaff
			.getRuns(this.integrationId(), cursor)
			.pipe(
				finalize(() => this.loadingMore.set(false)),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe({
				next: ({ items, nextCursor }) => {
					// The list was read again meanwhile: this page does not go on from it
					if (this.nextCursor() !== cursor) {
						return;
					}
					const listed = new Set(this.runs().map(({ id }) => id));
					this.runs.update((runs) => [...runs, ...items.filter(({ id }) => !listed.has(id))]);
					this.nextCursor.set(nextCursor ?? null);
				},
				error: (error: HttpErrorResponse) => this.errors.handleError(error)
			});
	}

	/** Shows a run just started, or the live run a start met, and follows it. */
	follow(run: IHubstaffRun): void {
		// A list asked for before the run was started does not have it, so it is asked for again
		const unread = this.loading() || this.loadFailed();
		this.reading?.unsubscribe();
		this.show(run);
		this.host.nativeElement.scrollIntoView?.({ block: 'nearest' });
		if (unread) {
			this.reload();
		}
	}

	/** Asks a live run to stop: it ends once the step it is in stops, and until then is shown as being canceled. */
	cancel(run: IHubstaffRun): void {
		if (this.canceling().has(run.id)) {
			return;
		}
		const integrationId = this.integrationId();
		this.markCanceling(run.id, true);
		this.hubstaff
			.cancelRun(integrationId, run.id)
			.pipe(
				filter(() => this.integrationId() === integrationId),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe({
				next: (answer) => this.show(this.newerOf(answer, [run])),
				error: (error: HttpErrorResponse) => {
					if (this.integrationId() !== integrationId) {
						return;
					}
					this.markCanceling(run.id, false);
					if (error?.status === HttpStatus.CONFLICT) {
						// It ended before the request came
						this.reload();
						return;
					}
					this.errors.handleError(error);
				}
			});
	}

	/** Shows or hides the records a run left. */
	toggleIssues(run: IHubstaffRun): void {
		this.opened.update((opened) => withId(opened, run.id, !opened.has(run.id)));
	}

	statusKey(run: IHubstaffRun): string {
		return statusKeyOf(run, this.canceling().has(run.id));
	}

	/** The name of the Hubstaff organization a run read; its id when the connection does not list it any more. */
	organizationOf(run: IHubstaffRun): string {
		const id = run.hubstaffOrganizationId;
		return this.organizations().find((organization) => String(organization.id) === id)?.name ?? id ?? '';
	}

	private reset(): void {
		this.readingMore?.unsubscribe();
		this.stopPolling();
		this.runs.set([]);
		this.followed.set(null);
		this.nextCursor.set(null);
		this.canceling.set(new Set());
		this.opened.set(new Set());
		this.reload();
	}

	/**
	 * A run as answered, or as shown when it ended after the answer was asked for, while it was live: the answer may be
	 * from before its end. A run that had ended by then may be live again, as a failed one can be retried.
	 */
	private newerOf(answered: IHubstaffRun, asked: IHubstaffRun[]): IHubstaffRun {
		const isSame = ({ id }: IHubstaffRun) => id === answered.id;
		const shown = this.runs().find(isSame);
		const endedSince = shown && !isLiveRun(shown) && asked.some((run) => isSame(run) && isLiveRun(run));
		return endedSince && isLiveRun(answered) ? shown : answered;
	}

	/** Puts a run in its place in the list, or first when it is not listed, and follows it while it is live. */
	private show(run: IHubstaffRun): void {
		const before = this.runs();
		const listed = before.some(({ id }) => id === run.id);
		this.runs.set(listed ? before.map((other) => (other.id === run.id ? run : other)) : [run, ...before]);
		this.followLive();
		this.tellEnded(before, [run]);
	}

	/** Tells the page of the runs that were live before and have ended by now. */
	private tellEnded(before: IHubstaffRun[], now: IHubstaffRun[]): void {
		const live = new Set(before.filter(isLiveRun).map(({ id }) => id));
		for (const run of now) {
			if (live.has(run.id) && !isLiveRun(run)) {
				this.markCanceling(run.id, false);
				this.ended.emit(run);
			}
		}
	}

	/** Reads the live run again and again until it ends; nothing while no run is live. */
	private followLive(): void {
		const live = this.runs().find(isLiveRun);
		if (!live) {
			this.stopPolling();
			return;
		}
		if (this.polledId === live.id && !this.polling?.closed) {
			return;
		}
		this.stopPolling();
		this.polledId = live.id;
		this.followed.set(live.id);
		const integrationId = this.integrationId();
		let failures = 0;
		this.polling = timer(HUBSTAFF_RUN_POLL_MS, HUBSTAFF_RUN_POLL_MS)
			.pipe(
				exhaustMap(() =>
					this.hubstaff.getRun(integrationId, live.id).pipe(
						timeout(HUBSTAFF_RUN_READ_TIMEOUT_MS),
						map((run) => ({ run, status: 0 })),
						catchError((error: HttpErrorResponse) =>
							of({ run: null as IHubstaffRun | null, status: error?.status ?? 0 })
						)
					)
				)
			)
			.subscribe(({ run, status }) => {
				if (run) {
					failures = 0;
					this.progressLost.set(false);
					this.show(run);
					return;
				}
				failures += 1;
				if (REFUSED_FOR_GOOD.has(status)) {
					this.polling?.unsubscribe();
					this.progressLost.set(true);
				} else if (failures >= HUBSTAFF_RUN_READ_FAILURES) {
					this.progressLost.set(true);
				}
			});
	}

	private stopPolling(): void {
		this.polling?.unsubscribe();
		this.polling = undefined;
		this.polledId = null;
		this.progressLost.set(false);
	}

	private markCanceling(id: ID, on: boolean): void {
		if (this.canceling().has(id) !== on) {
			this.canceling.update((ids) => withId(ids, id, on));
		}
	}
}

/** A set with an id in it, or without it. */
function withId(ids: ReadonlySet<ID>, id: ID, present: boolean): ReadonlySet<ID> {
	const next = new Set(ids);
	if (present) {
		next.add(id);
	} else {
		next.delete(id);
	}
	return next;
}
