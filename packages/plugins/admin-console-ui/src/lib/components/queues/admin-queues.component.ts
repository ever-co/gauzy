import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ADMIN_BACKLOG_ROWS } from '../../admin-console-ui.constants';
import { consoleRead } from '../../common/console-read';
import { ConsoleQueueCountsState, IConsoleBacklogCount, IConsoleQueues } from '../../models/admin-console.model';
import { AdminConsoleAccessService } from '../../services/admin-console-access.service';
import { AdminConsoleApiService } from '../../services/admin-console-api.service';
import { AdminFormatService } from '../../services/admin-format.service';
import { AdminNoticeComponent } from '../shared/admin-notice.component';

/** One line of what waits outside the queues: the events of one consumer, or the deliveries of one endpoint. */
interface IBacklogRow extends IConsoleBacklogCount {
	id: string;
}

interface IBacklogTable {
	key: 'outbox' | 'webhooks';
	titleKey: string;
	hintKey: string;
	nameKey: string;
	/** Everything that waits, and what it is called: it is not the sum of the rows. */
	overall: IConsoleBacklogCount;
	overallKey: string;
	rows: IBacklogRow[];
	/** Says which rows the API lists, and how many at most. */
	listedKey: string;
}

const UNCOUNTED_KEYS: Readonly<Record<Exclude<ConsoleQueueCountsState, 'COUNTED'>, string>> = {
	NOT_VISIBLE: 'ADMIN_CONSOLE.QUEUES.NOT_VISIBLE',
	UNREACHABLE: 'ADMIN_CONSOLE.QUEUES.UNREACHABLE'
};

/**
 * Queues: what waits, runs and failed on each queue, and the two backlogs that wait outside them, events not handled
 * yet and webhook deliveries not made yet. An installation that runs its background work inside each process has no
 * queues, which the page says; its backlogs count all the same.
 */
@Component({
	selector: 'ngx-admin-queues',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [AdminNoticeComponent, NbButtonModule, TranslatePipe],
	templateUrl: './admin-queues.component.html',
	styleUrl: './admin-queues.component.scss'
})
export class AdminQueuesComponent implements OnInit {
	private readonly api = inject(AdminConsoleApiService);
	private readonly access = inject(AdminConsoleAccessService);
	protected readonly format = inject(AdminFormatService);

	protected readonly rowLimit = ADMIN_BACKLOG_ROWS;
	protected readonly read = consoleRead<IConsoleQueues>();

	protected readonly backlogs = computed<IBacklogTable[]>(() => {
		const answer = this.read.answer();
		if (!answer) return [];
		const { outbox, webhooks } = answer.backlog;
		return [
			{
				key: 'outbox',
				titleKey: 'ADMIN_CONSOLE.QUEUES.OUTBOX',
				hintKey: 'ADMIN_CONSOLE.QUEUES.OUTBOX_HINT',
				nameKey: 'ADMIN_CONSOLE.QUEUES.CONSUMER',
				overall: outbox,
				// An event is counted here once, and in the row of each consumer that has not handled it.
				overallKey: 'ADMIN_CONSOLE.QUEUES.ALL_EVENTS',
				rows: outbox.consumers.map((consumer) => ({ ...consumer, id: consumer.consumerKey })),
				listedKey: 'ADMIN_CONSOLE.QUEUES.CONSUMERS_LISTED'
			},
			{
				key: 'webhooks',
				titleKey: 'ADMIN_CONSOLE.QUEUES.WEBHOOKS',
				hintKey: 'ADMIN_CONSOLE.QUEUES.WEBHOOKS_HINT',
				nameKey: 'ADMIN_CONSOLE.QUEUES.SUBSCRIPTION',
				overall: webhooks,
				overallKey: 'ADMIN_CONSOLE.QUEUES.ALL_SUBSCRIPTIONS',
				rows: webhooks.endpoints.map((endpoint) => ({ ...endpoint, id: endpoint.subscriptionId })),
				listedKey: 'ADMIN_CONSOLE.QUEUES.SUBSCRIPTIONS_LISTED'
			}
		];
	});

	ngOnInit(): void {
		this.load();
	}

	load(): void {
		this.read.start(this.api.queues(), this.access.noteOutcome);
	}

	/** Why a queue has no counts; none for one that was counted. */
	protected uncountedKey(state: ConsoleQueueCountsState): string | null {
		return state === 'COUNTED' ? null : UNCOUNTED_KEYS[state];
	}

	/** The age of the oldest one waiting, when the counts were read. */
	protected ageAt(oldestAt: string | null, readAt: string): string {
		if (!oldestAt) return '–';
		return this.format.duration(new Date(readAt).getTime() - new Date(oldestAt).getTime());
	}
}
