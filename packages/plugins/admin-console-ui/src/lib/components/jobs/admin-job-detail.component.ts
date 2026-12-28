import { DatePipe, JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { distinctUntilChanged, finalize, map, Observable } from 'rxjs';
import { ID, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import {
	ADMIN_CONSOLE_LINK,
	ADMIN_JOBS_PATH,
	ADMIN_PAGE_SIZE,
	ADMIN_RUN_CHART_READ,
	JOB_CONTROL_REASON_MAX_LENGTH
} from '../../admin-console-ui.constants';
import { consoleRead } from '../../common/console-read';
import { runTone } from '../../common/console-status';
import { endOfDay, startOfDay } from '../../common/day-range';
import {
	IConsoleJob,
	IConsoleJobControl,
	IConsoleJobRun,
	IConsoleRunRequest,
	IPage
} from '../../models/admin-console.model';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { AdminConsoleApiService } from '../../services/admin-console-api.service';
import { AdminFormatService } from '../../services/admin-format.service';
import { askAdminAction } from '../shared/admin-action-dialog.component';
import { AdminNoticeComponent } from '../shared/admin-notice.component';
import { AdminPagerComponent } from '../shared/admin-pager.component';
import { AdminStatusComponent } from '../shared/admin-status.component';
import { AdminRunChartComponent } from './admin-run-chart.component';
import { runStatusKey, runTriggerKey } from './job-names';
import { runChartOf, runChartStart } from './run-chart';

/** The attempts read for the chart, and when: the chart's last day is the day of the read. */
interface IChartRead extends IPage<IConsoleJobRun> {
	readAt: Date;
}

/**
 * One job: its schedule and state, its attempts of the last 14 days, and its run history from the ledger. With the
 * permission to manage jobs it can be paused, resumed and run now; a run asked for is started by the next process
 * that takes it, so the page says it was requested and not that it ran.
 */
@Component({
	selector: 'ngx-admin-job-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		AdminNoticeComponent,
		AdminPagerComponent,
		AdminRunChartComponent,
		AdminStatusComponent,
		DatePipe,
		FormsModule,
		JsonPipe,
		NbButtonModule,
		NbInputModule,
		NbSelectModule,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './admin-job-detail.component.html',
	styleUrl: './admin-job-detail.component.scss'
})
export class AdminJobDetailComponent implements OnInit {
	private readonly api = inject(AdminConsoleApiService);
	private readonly dialogs = inject(NbDialogService);
	private readonly route = inject(ActivatedRoute);
	private readonly store = inject(Store);
	private readonly toastr = inject(ToastrService);
	private readonly destroyRef = inject(DestroyRef);
	protected readonly access = inject(AdminConsoleAccessService);
	protected readonly format = inject(AdminFormatService);

	protected readonly jobsLink = `${ADMIN_CONSOLE_LINK}/${ADMIN_JOBS_PATH}`;
	protected readonly pageSize = ADMIN_PAGE_SIZE;
	protected readonly statuses = Object.values(JobExecutionStatus);
	protected readonly triggers = Object.values(JobTrigger);
	protected readonly statusKey = runStatusKey;
	protected readonly triggerKey = runTriggerKey;
	protected readonly runTone = runTone;

	protected readonly jobId = signal('');
	protected readonly jobRead = consoleRead<IConsoleJob>();
	protected readonly runsRead = consoleRead<IPage<IConsoleJobRun>>();
	protected readonly chartRead = consoleRead<IChartRead>();

	protected readonly status = signal<JobExecutionStatus | ''>('');
	protected readonly trigger = signal<JobTrigger | ''>('');
	protected readonly from = signal('');
	protected readonly to = signal('');
	protected readonly offset = signal(0);
	/** The attempt whose error and counters are open. */
	protected readonly openRunId = signal<ID | null>(null);

	private readonly user = toSignal(this.store.user$, { initialValue: null });

	protected readonly chart = computed(() => {
		const read = this.chartRead.answer();
		return read ? runChartOf(read.items, read.total, read.readAt) : null;
	});
	protected readonly successRate = computed(() => {
		const summary = this.jobRead.answer()?.summary;
		return summary ? this.format.successRate(summary.runs14d, summary.failures14d) : null;
	});
	protected readonly hasFilters = computed(() => !!(this.status() || this.trigger() || this.from() || this.to()));

	ngOnInit(): void {
		this.route.paramMap
			.pipe(
				map((params) => params.get('jobId') ?? ''),
				distinctUntilChanged(),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((jobId) => this.open(jobId));
	}

	load(): void {
		this.loadJob();
		this.loadRuns();
		this.loadChart();
	}

	protected loadJob(): void {
		this.jobRead.start(this.api.job(this.jobId()), this.access.noteRefusal);
	}

	protected loadRuns(): void {
		this.openRunId.set(null);
		this.runsRead.start(
			this.api.jobRuns(this.jobId(), {
				status: this.status() || null,
				trigger: this.trigger() || null,
				startedAfter: startOfDay(this.from()),
				startedBefore: endOfDay(this.to()),
				limit: this.pageSize,
				offset: this.offset()
			}),
			this.access.noteRefusal
		);
	}

	protected loadChart(): void {
		const readAt = new Date();
		this.chartRead.start(
			this.api
				.jobRuns(this.jobId(), { startedAfter: runChartStart(readAt), limit: ADMIN_RUN_CHART_READ })
				.pipe(map((page) => ({ ...page, readAt })))
		);
	}

	/** A changed filter starts again at the newest attempt. */
	protected applyFilters(): void {
		this.offset.set(0);
		this.loadRuns();
	}

	protected clearFilters(): void {
		this.status.set('');
		this.trigger.set('');
		this.from.set('');
		this.to.set('');
		this.applyFilters();
	}

	protected goTo(offset: number): void {
		this.offset.set(offset);
		this.loadRuns();
	}

	protected toggleRun(run: IConsoleJobRun): void {
		this.openRunId.update((open) => (open === run.id ? null : run.id));
	}

	/** Whether an attempt left anything to open: its error, or the job's own counters. */
	protected hasDetails(run: IConsoleJobRun): boolean {
		return !!run.lastError || this.hasCounters(run);
	}

	protected hasCounters(run: IConsoleJobRun): boolean {
		const { metadata } = run;
		return typeof metadata === 'string' ? !!metadata : !!metadata && Object.keys(metadata).length > 0;
	}

	/** The API names the operator by id only: the reader's own actions read as theirs, another's as an operator's. */
	protected operatorKey(userId: ID): string {
		return userId === this.user()?.id ? 'ADMIN_CONSOLE.BY_YOU' : 'ADMIN_CONSOLE.BY_OPERATOR';
	}

	protected togglePause(job: IConsoleJob): void {
		const { paused, version } = job.control;
		const words = paused ? 'ADMIN_CONSOLE.JOB.RESUME' : 'ADMIN_CONSOLE.JOB.PAUSE';
		askAdminAction<IConsoleJobControl>(this.dialogs, {
			titleKey: `${words}_TITLE`,
			messageKey: `${words}_MESSAGE`,
			params: { name: this.nameOf(job) },
			confirmKey: words,
			reasonMaxLength: JOB_CONTROL_REASON_MAX_LENGTH,
			submit: (reason) =>
				this.readAgainAfter(this.api.changeJobControl(job.jobId, { paused: !paused, reason, version }))
		}).subscribe((control) => {
			if (control) this.toastr.success(control.paused ? 'ADMIN_CONSOLE.JOB.PAUSED' : 'ADMIN_CONSOLE.JOB.RESUMED');
		});
	}

	protected runNow(job: IConsoleJob): void {
		askAdminAction<IConsoleRunRequest>(this.dialogs, {
			titleKey: 'ADMIN_CONSOLE.JOB.RUN_TITLE',
			messageKey: job.control.paused ? 'ADMIN_CONSOLE.JOB.RUN_PAUSED_MESSAGE' : 'ADMIN_CONSOLE.JOB.RUN_MESSAGE',
			params: { name: this.nameOf(job) },
			confirmKey: 'ADMIN_CONSOLE.JOB.RUN',
			submit: () => this.readAgainAfter(this.api.runJob(job.jobId))
		}).subscribe((request) => {
			if (request) this.toastr.success('ADMIN_CONSOLE.JOBS.RUN_REQUESTED');
		});
	}

	protected nameOf(job: IConsoleJob): string {
		return job.summary?.jobName || job.jobId;
	}

	/** A change that was refused says the page behind the dialog is out of date as surely as one that was made. */
	private readAgainAfter<T>(change: Observable<T>): Observable<T> {
		return change.pipe(finalize(() => this.loadJob()));
	}

	/** Another job in the same page: nothing of the one before it may stay on screen. */
	private open(jobId: string): void {
		this.jobId.set(jobId);
		this.jobRead.clear();
		this.runsRead.clear();
		this.chartRead.clear();
		this.offset.set(0);
		this.load();
	}
}
