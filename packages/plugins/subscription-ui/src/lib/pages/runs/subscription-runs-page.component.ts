import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	inject,
	signal,
	untracked,
	viewChild
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID, IPagination, PermissionsEnum } from '@gauzy/contracts';
import { dayOf, endOfDay } from '../../common/day';
import { pageRead } from '../../common/page-read';
import { RetryKey } from '../../common/retry-key';
import { dueCount, failureCount, reasonKey, runOf, subscriptionsToRun } from '../../common/run-lines';
import { askBefore } from '../../components/shared/subscription-action-dialog.component';
import { SubscriptionInactiveDirective } from '../../components/shared/subscription-inactive.directive';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPagerComponent } from '../../components/shared/subscription-pager.component';
import { SubscriptionPickerComponent } from '../../components/shared/subscription-picker.component';
import { IChoice, IRunLine, IRunPreview, ISubscriptionPlan } from '../../models/subscription.model';
import { SubscriptionAccessService } from '../../services/subscription-access.service';
import { SubscriptionFormatService } from '../../services/subscription-format.service';
import { SubscriptionLookupService } from '../../services/subscription-lookup.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import { PAGE_SIZE, PLANS_READ, RUN_SIZE, SUBSCRIPTIONS_LINK } from '../../subscription-ui.constants';
import { SubscriptionRunHistoryComponent } from './subscription-run-history.component';

/**
 * Sales → Subscriptions → Billing runs. A run is started in two steps: the preview says what it would bill, and only
 * what the preview showed is then billed. The runs so far are below.
 */
@Component({
	selector: 'ngx-subscription-runs-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbInputModule,
		RouterLink,
		SubscriptionInactiveDirective,
		SubscriptionNoticeComponent,
		SubscriptionPagerComponent,
		SubscriptionPickerComponent,
		SubscriptionRunHistoryComponent,
		TranslatePipe
	],
	templateUrl: './subscription-runs-page.component.html',
	styleUrl: './subscription-runs-page.component.scss'
})
export class SubscriptionRunsPageComponent {
	private readonly access = inject(SubscriptionAccessService);
	private readonly api = inject(SubscriptionsApiService);
	private readonly dialogs = inject(NbDialogService);
	private readonly lookup = inject(SubscriptionLookupService);
	protected readonly format = inject(SubscriptionFormatService);
	private readonly runHistory = viewChild(SubscriptionRunHistoryComponent);

	protected readonly home = SUBSCRIPTIONS_LINK;
	protected readonly pageSize = PAGE_SIZE;
	protected readonly runSize = RUN_SIZE;
	protected readonly reasonKey = reasonKey;
	protected readonly mayBill = this.access.mayBill;
	protected readonly maySeeRuns = computed(() => this.access.holds(PermissionsEnum.OPERATIONS_VIEW));

	protected readonly today = dayOf(new Date());
	protected readonly day = signal(this.today);
	protected readonly planId = signal<ID | null>(null);
	protected readonly dayWrong = computed(() => this.day() > this.today);

	private readonly plans = pageRead<IPagination<ISubscriptionPlan>>();
	protected readonly planChoices = computed<IChoice[]>(() =>
		(this.plans.answer()?.items ?? []).map(({ id, name }) => ({ value: id, label: name }))
	);

	protected readonly preview = pageRead<IRunPreview>();
	/** How many subscriptions a run of the preview would change. */
	protected readonly count = computed(() => {
		const preview = this.preview.answer();
		return preview ? subscriptionsToRun(preview).length : 0;
	});
	/** As many are due as a run takes, so there may be more. */
	protected readonly isFull = computed(() => {
		const preview = this.preview.answer();
		return !!preview && dueCount(preview) >= RUN_SIZE;
	});
	protected readonly offset = signal(0);
	protected readonly shownLines = computed(() =>
		(this.preview.answer()?.lines ?? []).slice(this.offset(), this.offset() + PAGE_SIZE)
	);
	private readonly customerRead = pageRead<ReadonlyMap<ID, string>>();
	private readonly planRead = pageRead<ReadonlyMap<ID, ISubscriptionPlan>>();

	/** A run was started from this page; the next preview takes the word back. */
	protected readonly isStarted = signal(false);
	private readonly key = new RetryKey();

	constructor() {
		effect(() => {
			if (!this.access.organizationId()) return;
			untracked(() => {
				this.planId.set(null);
				this.isStarted.set(false);
				this.forget();
				this.plans.clear();
				this.plans.start(this.api.plans({ skip: 0, take: PLANS_READ }));
			});
		});
	}

	/** Narrows the run. What was previewed before is no longer what would be billed, so it goes. */
	protected narrow(change: { day?: string; planId?: ID | null }): void {
		if (change.day !== undefined) this.day.set(change.day);
		if (change.planId !== undefined) this.planId.set(change.planId);
		this.forget();
	}

	protected look(): void {
		if (this.dayWrong() || this.preview.loading()) return;
		this.isStarted.set(false);
		this.preview.start(
			this.api.previewRun({
				asOf: endOfDay(this.day(), new Date()),
				planId: this.planId() ?? undefined,
				limit: RUN_SIZE
			}),
			() => this.goTo(0)
		);
	}

	/** Turns the pages of the preview; the names of a page are read when it is shown. */
	protected goTo(offset: number): void {
		this.offset.set(offset);
		const lines = this.shownLines();
		this.customerRead.start(this.lookup.customers(lines.map((line) => line.customerId)));
		this.planRead.start(this.lookup.plans(lines.map((line) => line.planId)));
	}

	protected nameOf(line: IRunLine): string | null {
		return this.customerRead.answer()?.get(line.customerId ?? '') ?? null;
	}

	protected planOf(line: IRunLine): string {
		return this.planRead.answer()?.get(line.planId ?? '')?.name ?? '–';
	}

	/** What a run of the preview comes to: how many subscriptions, how many charges fail, and one amount per currency. */
	protected figures(preview: IRunPreview): { count: string; failures: string; totals: string } {
		return {
			count: this.format.quantity(this.count()),
			failures: this.format.quantity(failureCount(preview)),
			totals: preview.totals.map((total) => this.format.money(total.amount, total.currency)).join(', ') || '–'
		};
	}

	/** Asks once more, and starts the run the preview showed. */
	protected start(): void {
		const preview = this.preview.answer();
		if (!preview || !this.count()) return;
		const run = runOf(preview);
		askBefore(this.dialogs, {
			titleKey: 'SUBSCRIPTIONS.RUNS.START.TITLE',
			messageKey: 'SUBSCRIPTIONS.RUNS.SUMMARY',
			confirmKey: 'SUBSCRIPTIONS.RUNS.START.BUTTON',
			params: this.figures(preview),
			submit: () => this.api.startRun(run, this.key.for(run)),
			done: () => {
				this.key.done();
				this.forget();
				this.isStarted.set(true);
				this.runHistory()?.refresh();
			},
			refused: (error) => this.key.failed(error)
		});
	}

	private forget(): void {
		this.preview.clear();
		this.offset.set(0);
	}
}
