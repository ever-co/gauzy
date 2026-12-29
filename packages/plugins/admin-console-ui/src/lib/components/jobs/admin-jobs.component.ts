import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ADMIN_CONSOLE_LINK, ADMIN_JOBS_PATH } from '../../admin-console-ui.constants';
import { consoleRead } from '../../common/console-read';
import { runTone, StatusTone } from '../../common/console-status';
import { IConsoleJob } from '../../models/admin-console.model';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { AdminConsoleApiService } from '../../services/admin-console-api.service';
import { AdminFormatService, IFailedRuns } from '../../services/admin-format.service';
import { AdminNoticeComponent } from '../shared/admin-notice.component';
import { AdminStatusComponent } from '../shared/admin-status.component';
import { runStatusKey } from './job-names';

/** What a job is picked by: every job, or the ones that failed last, are paused, or never ran. */
type JobStateFilter = 'all' | 'failing' | 'paused' | 'never';

const JOB_STATE_FILTERS: readonly JobStateFilter[] = ['all', 'failing', 'paused', 'never'];

const JOB_STATE_FILTER_KEYS: Readonly<Record<JobStateFilter, string>> = {
	all: 'ADMIN_CONSOLE.FILTERS.ANY',
	failing: 'ADMIN_CONSOLE.JOBS.FILTER_FAILING',
	paused: 'ADMIN_CONSOLE.JOBS.PAUSED',
	never: 'ADMIN_CONSOLE.JOBS.NEVER_RAN'
};

/** One row of the list, with everything the template shows already worked out. */
interface IJobRow {
	job: IConsoleJob;
	name: string;
	owner: string;
	tone: StatusTone;
	stateKey: string;
	isFailing: boolean;
	/** Known to have no run; a job without a summary may have some. */
	neverRan: boolean;
	/** How many of the runs of the last 14 days failed; none for a job without a run. */
	failed: IFailedRuns | null;
}

/**
 * Background jobs: every job this installation runs, on any of its processes, with its schedule, its last outcome and
 * its last 14 days. The API answers them all at once, so the filters work on what was read.
 */
@Component({
	selector: 'ngx-admin-jobs',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		AdminNoticeComponent,
		AdminStatusComponent,
		FormsModule,
		NbButtonModule,
		NbInputModule,
		NbSelectModule,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './admin-jobs.component.html',
	styleUrl: './admin-jobs.component.scss'
})
export class AdminJobsComponent implements OnInit {
	private readonly api = inject(AdminConsoleApiService);
	private readonly access = inject(AdminConsoleAccessService);
	protected readonly format = inject(AdminFormatService);

	protected readonly jobsLink = `${ADMIN_CONSOLE_LINK}/${ADMIN_JOBS_PATH}`;
	protected readonly stateFilters = JOB_STATE_FILTERS;
	protected readonly filterKeys = JOB_STATE_FILTER_KEYS;

	protected readonly read = consoleRead<IConsoleJob[]>();
	protected readonly search = signal('');
	protected readonly stateFilter = signal<JobStateFilter>('all');
	/** The plugin whose jobs are shown; empty for every one. */
	protected readonly owner = signal('');

	private readonly rows = computed(() => (this.read.answer() ?? []).map((job) => this.rowOf(job)));

	/** The plugins that own a job, for their filter. */
	protected readonly owners = computed(() =>
		[...new Set(this.rows().map((row) => row.owner))].filter(Boolean).sort((a, b) => a.localeCompare(b))
	);

	protected readonly shown = computed(() => {
		const text = this.search().trim().toLowerCase();
		return this.rows().filter((row) => {
			if (text && !`${row.name}\n${row.job.jobId}`.toLowerCase().includes(text)) return false;
			if (this.owner() && row.owner !== this.owner()) return false;
			switch (this.stateFilter()) {
				case 'failing':
					return row.isFailing;
				case 'paused':
					return row.job.control.paused;
				case 'never':
					return row.neverRan;
				default:
					return true;
			}
		});
	});

	protected readonly hasFilters = computed(
		() => !!this.search().trim() || this.stateFilter() !== 'all' || !!this.owner()
	);

	ngOnInit(): void {
		this.load();
	}

	load(): void {
		this.read.start(this.api.jobs(), this.access.noteOutcome);
	}

	protected clearFilters(): void {
		this.search.set('');
		this.stateFilter.set('all');
		this.owner.set('');
	}

	private rowOf(job: IConsoleJob): IJobRow {
		const { summary, control } = job;
		const status = summary?.lastStatus ?? null;
		return {
			job,
			name: summary?.jobName || job.jobId,
			owner: summary?.ownerPlugin ?? '',
			tone: control.paused ? 'warn' : runTone(status),
			stateKey: control.paused
				? 'ADMIN_CONSOLE.JOBS.PAUSED'
				: status
					? runStatusKey(status)
					: summary
						? 'ADMIN_CONSOLE.JOBS.NEVER_RAN'
						: 'ADMIN_CONSOLE.JOBS.NOT_KNOWN',
			isFailing: (summary?.consecutiveFailures ?? 0) > 0,
			neverRan: !!summary && !summary.lastRunAt,
			failed: summary ? this.format.failedRuns(summary.runs14d, summary.failures14d) : null
		};
	}
}
