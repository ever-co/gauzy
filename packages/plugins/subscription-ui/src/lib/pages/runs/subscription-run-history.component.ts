import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Subscription, timer } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { pageRead } from '../../common/page-read';
import { pagedList } from '../../common/paged-list';
import { reasonKey } from '../../common/run-lines';
import { isRunLive, runErrorOf, runProgressOf, runResultOf } from '../../common/run-progress';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPagerComponent } from '../../components/shared/subscription-pager.component';
import { SubscriptionStatusComponent } from '../../components/shared/subscription-status.component';
import { IRunOperation, IRunResult } from '../../models/subscription.model';
import { SubscriptionFormatService } from '../../services/subscription-format.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import { RUN_POLL_MS, SUBSCRIPTIONS_LINK } from '../../subscription-ui.constants';

/**
 * The billing runs so far, the newest first: what each came to, what failed in it, and how far one under way is. It
 * reads the operations of the platform, so it is shown to people who may see them.
 */
@Component({
	selector: 'ngx-subscription-run-history',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbButtonModule,
		RouterLink,
		SubscriptionNoticeComponent,
		SubscriptionPagerComponent,
		SubscriptionStatusComponent,
		TranslatePipe
	],
	templateUrl: './subscription-run-history.component.html',
	styleUrl: './subscription-run-history.component.scss'
})
export class SubscriptionRunHistoryComponent {
	private readonly api = inject(SubscriptionsApiService);
	protected readonly format = inject(SubscriptionFormatService);

	protected readonly home = SUBSCRIPTIONS_LINK;
	protected readonly reasonKey = reasonKey;
	protected readonly resultOf = runResultOf;
	protected readonly errorOf = runErrorOf;

	/** The run whose failures are open. */
	protected readonly opened = signal<ID | null>(null);
	/** The run under way with its steps, which the list does not carry. */
	private readonly live = pageRead<IRunOperation>();
	private wait?: Subscription;

	protected readonly list = pagedList<IRunOperation>((page) => this.api.runs(page), {
		onAnswer: (runs) => this.follow(runs),
		onReset: () => {
			this.opened.set(null);
			this.live.clear();
			this.wait?.unsubscribe();
		}
	});

	constructor() {
		inject(DestroyRef).onDestroy(() => this.wait?.unsubscribe());
	}

	/** Shows the newest runs, after one was started. */
	refresh(): void {
		this.list.restart();
	}

	/** How far the run under way is, and how wide that part of its bar is. */
	protected progressOf(run: IRunOperation): { done: string; total: string; share: string } | null {
		const read = this.live.answer();
		const progress = read?.id === run.id && isRunLive(run) ? runProgressOf(read) : null;
		if (!progress) return null;
		return {
			done: this.format.quantity(progress.done),
			total: this.format.quantity(progress.total),
			share: `${progress.total ? Math.min(100, (progress.done / progress.total) * 100) : 0}%`
		};
	}

	/** What a run looked at and left as it was. */
	protected leftOf(result: IRunResult): number {
		return result.skipped + result.held + result.refused;
	}

	protected dueBy(run: IRunOperation): string {
		return this.format.dateTime((run.input as { asOf?: string } | null)?.asOf);
	}

	protected toggle(id: ID): void {
		this.opened.update((opened) => (opened === id ? null : id));
	}

	/**
	 * An organization has one run at a time; while it is under way, the list is read again and again. An answer that does
	 * not come is asked for once more; one that is still on its way is waited for.
	 */
	private follow(runs: IRunOperation[]): void {
		this.wait?.unsubscribe();
		const run = runs.find(isRunLive);
		if (!run) return;
		this.live.start(this.api.run(run.id as ID));
		this.wait = timer(RUN_POLL_MS, RUN_POLL_MS).subscribe(() => {
			const { loading, refusal } = this.list.read;
			if (refusal() && refusal() !== 'failed') this.wait?.unsubscribe();
			else if (!loading()) this.list.load();
		});
	}
}
