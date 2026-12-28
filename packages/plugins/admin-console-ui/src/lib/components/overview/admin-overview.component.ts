import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { DeadLetterStatus, FeatureEnum, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { ADMIN_CONSOLE_LINK } from '../../admin-console-ui.constants';
import { ADMIN_AREAS, AdminAreaKey, IAdminArea } from '../../admin-console-ui.areas';
import { ConsoleRead, consoleRead } from '../../common/console-read';
import { StatusTone } from '../../common/console-status';
import {
	IConsoleDeadLetter,
	IConsoleJob,
	IConsoleQueues,
	IConsoleWorker,
	IPage
} from '../../models/admin-console.model';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { AdminConsoleApiService } from '../../services/admin-console-api.service';
import { AdminFormatService } from '../../services/admin-format.service';
import { AdminNoticeComponent } from '../shared/admin-notice.component';
import { AdminStatusComponent } from '../shared/admin-status.component';

/** One area in a sentence: what stands there now, and whether something waits for the operator. */
interface IAreaState {
	tone: StatusTone;
	key: string;
	params: Record<string, string>;
}

/** An administration page the product has outside the console, opened from its home as well. */
interface IRelatedPage {
	titleKey: string;
	link: string;
	permissions: PermissionsEnum[];
	feature?: FeatureEnum;
}

/** Each with the permissions and the feature of its own menu entry. */
const RELATED_PAGES: readonly IRelatedPage[] = [
	{
		titleKey: 'MENU.USERS',
		link: '/pages/users',
		permissions: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_USERS_VIEW],
		feature: FeatureEnum.FEATURE_USER
	},
	{
		titleKey: 'MENU.INVITE_PEOPLE',
		link: '/pages/employees/invites',
		permissions: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_INVITE_VIEW],
		feature: FeatureEnum.FEATURE_MANAGE_INVITE
	},
	{
		titleKey: 'MENU.FEATURES',
		link: '/pages/settings/features',
		permissions: [PermissionsEnum.ALL_ORG_EDIT, PermissionsEnum.ALL_ORG_VIEW]
	}
];

/**
 * The console home: each area the person may open, with its counts read from the area's own route, and the
 * administration pages the product has elsewhere. An area that does not answer says so by itself; when the API
 * refuses the person as the operator, one plain sentence stands for all of them.
 */
@Component({
	selector: 'ngx-admin-overview',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [AdminNoticeComponent, AdminStatusComponent, NbButtonModule, RouterLink, TranslatePipe],
	templateUrl: './admin-overview.component.html',
	styleUrl: './admin-overview.component.scss'
})
export class AdminOverviewComponent implements OnInit {
	private readonly api = inject(AdminConsoleApiService);
	private readonly format = inject(AdminFormatService);
	private readonly store = inject(Store);
	protected readonly access = inject(AdminConsoleAccessService);

	protected readonly home = ADMIN_CONSOLE_LINK;

	private readonly jobs = consoleRead<IConsoleJob[]>();
	private readonly workers = consoleRead<IConsoleWorker[]>();
	private readonly queues = consoleRead<IConsoleQueues>();
	private readonly deadLetters = consoleRead<IPage<IConsoleDeadLetter>>();
	private readonly reads: Readonly<Record<AdminAreaKey, ConsoleRead<unknown>>> = {
		jobs: this.jobs,
		workers: this.workers,
		queues: this.queues,
		deadLetters: this.deadLetters
	};

	/** The areas the person's permissions open, whether or not the API answered yet. */
	protected readonly areas = computed(() =>
		ADMIN_AREAS.filter((area) => (area.needsManage ? this.access.canManageJobs() : this.access.canViewJobs()))
	);

	/** Every area answers 404 while the console is off for the tenant: one sentence says it for all. */
	protected readonly refusal = computed(() => {
		if (this.access.operatorRefusal()) return this.access.operatorRefusal();
		const isOff = this.areas().some((area) => this.reads[area.key].refusal() === 'off');
		return isOff ? 'off' : null;
	});

	/**
	 * Without the permission of any area, or refused by the API as somebody who does not operate the installation. An
	 * installation that names no operator is another matter: its notice says how to name one.
	 */
	protected readonly isForOperatorOnly = computed(() => {
		const refusal = this.access.operatorRefusal();
		return refusal ? refusal === 'operator' : !this.areas().length;
	});

	protected readonly loading = computed(() => this.areas().some((area) => this.reads[area.key].loading()));

	protected readonly relatedPages = computed(() =>
		RELATED_PAGES.filter(
			(page) =>
				page.permissions.some((permission) => this.store.hasPermission(permission)) &&
				(!page.feature || this.store.hasFeatureEnabled(page.feature))
		)
	);

	/** Whether there is anything to read again; after a refusal too, for an operator who was named meanwhile. */
	protected readonly canRefresh = computed(() => this.access.holdsJobsView() || this.access.holdsJobsManage());

	ngOnInit(): void {
		// Refused on another page of the console already: asked again on Refresh only.
		if (!this.access.operatorRefusal()) this.load();
	}

	load(): void {
		const settled = this.access.noteOutcome;
		if (this.access.holdsJobsView()) {
			this.jobs.start(this.api.jobs(), settled);
			this.workers.start(this.api.workers(), settled);
			this.queues.start(this.api.queues(), settled);
		}
		if (this.access.holdsJobsManage()) {
			// One row is enough: the page carries the total.
			this.deadLetters.start(this.api.deadLetters({ status: DeadLetterStatus.NEW, limit: 1 }), settled);
		}
	}

	protected stateOf(area: IAdminArea): IAreaState {
		const read = this.reads[area.key];
		// A refresh that failed says so: the counts of the read before it would look like new ones.
		if (read.refusal() === 'failed') return { tone: 'warn', key: 'ADMIN_CONSOLE.OVERVIEW.NO_ANSWER', params: {} };
		if (read.refusal()) return { tone: 'quiet', key: 'ADMIN_CONSOLE.OVERVIEW.NO_ACCESS', params: {} };
		if (read.answer() === null) return { tone: 'quiet', key: 'ADMIN_CONSOLE.LOADING', params: {} };
		switch (area.key) {
			case 'jobs':
				return this.jobsState(this.jobs.answer() ?? []);
			case 'workers':
				return this.workersState(this.workers.answer() ?? []);
			case 'queues':
				return this.queuesState(this.queues.answer() as IConsoleQueues);
			default:
				return this.deadLettersState(this.deadLetters.answer()?.total ?? 0);
		}
	}

	private jobsState(jobs: IConsoleJob[]): IAreaState {
		const failing = jobs.filter((job) => (job.summary?.consecutiveFailures ?? 0) > 0).length;
		const paused = jobs.filter((job) => job.control.paused).length;
		return {
			tone: failing > 0 ? 'bad' : paused > 0 ? 'warn' : 'good',
			key: 'ADMIN_CONSOLE.OVERVIEW.JOBS',
			params: this.counts({ total: jobs.length, failing, paused })
		};
	}

	private workersState(workers: IConsoleWorker[]): IAreaState {
		const lost = workers.filter((worker) => worker.lost).length;
		return {
			tone: lost > 0 ? 'bad' : 'good',
			key: 'ADMIN_CONSOLE.OVERVIEW.WORKERS',
			params: this.counts({ total: workers.length, lost })
		};
	}

	private queuesState(queues: IConsoleQueues): IAreaState {
		const { outbox, webhooks } = queues.backlog;
		const failing = outbox.failing + webhooks.failing;
		const pending = outbox.pending + webhooks.pending;
		const tone: StatusTone = failing > 0 ? 'warn' : 'good';
		if (queues.mode === 'INLINE') {
			return { tone, key: 'ADMIN_CONSOLE.OVERVIEW.QUEUES_INLINE', params: this.counts({ pending, failing }) };
		}
		const waiting = queues.queues.reduce((sum, queue) => sum + (queue.counts?.waiting ?? 0), 0);
		const total = queues.queues.length;
		const uncounted = queues.queues.filter((queue) => !queue.counts).length;
		if (uncounted > 0) {
			// A queue only another process sees is no fault; a store that did not answer may be one.
			const isUnreachable = queues.queues.some((queue) => queue.state === 'UNREACHABLE');
			return {
				tone: failing > 0 || isUnreachable ? 'warn' : 'quiet',
				key: 'ADMIN_CONSOLE.OVERVIEW.QUEUES_PARTIAL',
				params: this.counts({ total, uncounted, waiting, pending, failing })
			};
		}
		return {
			tone,
			key: 'ADMIN_CONSOLE.OVERVIEW.QUEUES',
			params: this.counts({ total, waiting, pending, failing })
		};
	}

	private deadLettersState(waiting: number): IAreaState {
		return {
			tone: waiting > 0 ? 'bad' : 'good',
			key: 'ADMIN_CONSOLE.OVERVIEW.DEAD_LETTERS',
			params: this.counts({ total: waiting })
		};
	}

	private counts(values: Record<string, number>): Record<string, string> {
		return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, this.format.number(value)]));
	}
}
