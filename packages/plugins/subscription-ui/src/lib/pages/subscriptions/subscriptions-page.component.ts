import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Subject, switchMap, timer } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { pageRead } from '../../common/page-read';
import { pagedList } from '../../common/paged-list';
import { nextBillOf, stateNote } from '../../common/subscription-status';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPagerComponent } from '../../components/shared/subscription-pager.component';
import { SubscriptionPickerComponent } from '../../components/shared/subscription-picker.component';
import { SubscriptionSelectLabelDirective } from '../../components/shared/subscription-select-label.directive';
import { SubscriptionStatusComponent } from '../../components/shared/subscription-status.component';
import { IChoice, ISubscription, ISubscriptionPlan, SUBSCRIPTION_STATUSES } from '../../models/subscription.model';
import { SubscriptionFormatService } from '../../services/subscription-format.service';
import { SubscriptionLookupService } from '../../services/subscription-lookup.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import { SUBSCRIPTIONS_LINK } from '../../subscription-ui.constants';

/** How long the letters of a name may still change before the customers are looked up. */
const TYPING_MS = 250;

/** Sales → Subscriptions: who is subscribed to what, the newest first, narrowed to a state, a plan or a customer. */
@Component({
	selector: 'ngx-subscriptions-page',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		NbButtonModule,
		NbSelectModule,
		RouterLink,
		SubscriptionNoticeComponent,
		SubscriptionPagerComponent,
		SubscriptionPickerComponent,
		SubscriptionSelectLabelDirective,
		SubscriptionStatusComponent,
		TranslatePipe
	],
	templateUrl: './subscriptions-page.component.html',
	styleUrl: '../../styles/subscriptions.scss'
})
export class SubscriptionsPageComponent {
	private readonly api = inject(SubscriptionsApiService);
	private readonly lookup = inject(SubscriptionLookupService);
	protected readonly format = inject(SubscriptionFormatService);

	protected readonly home = SUBSCRIPTIONS_LINK;
	protected readonly statuses = SUBSCRIPTION_STATUSES;
	protected readonly noteOf = stateNote;
	protected readonly nextBillOf = nextBillOf;

	protected readonly status = signal('');
	protected readonly planId = signal<ID | null>(null);
	protected readonly customerId = signal<ID | null>(null);
	protected readonly isNarrowed = computed(() => !!(this.status() || this.planId() || this.customerId()));

	private readonly plansRead = pageRead<ISubscriptionPlan[]>();
	private readonly planNames = pageRead<ReadonlyMap<ID, ISubscriptionPlan>>();
	private readonly customerNames = pageRead<ReadonlyMap<ID, string>>();

	protected readonly planChoices = signal<IChoice[]>([]);
	protected readonly customerChoices = signal<IChoice[]>([]);
	protected readonly mayReadCustomers = computed(() => this.lookup.mayReadCustomers());
	protected readonly letters = new Subject<string>();

	protected readonly list = pagedList<ISubscription>(
		(page) =>
			this.api.subscriptions({
				...page,
				status: this.status(),
				planId: this.planId(),
				customerId: this.customerId()
			}),
		{ onAnswer: (items) => this.readNames(items), onReset: () => this.startAfresh() }
	);

	constructor() {
		this.letters
			.pipe(
				// The search before is dropped at once and not when the typing rests: it may be another organization's.
				switchMap((letters) => timer(TYPING_MS).pipe(switchMap(() => this.lookup.findCustomers(letters)))),
				takeUntilDestroyed()
			)
			.subscribe((choices) => this.customerChoices.set(choices));
	}

	protected narrow(change: { status?: string; planId?: ID | null; customerId?: ID | null }): void {
		if (change.status !== undefined) this.status.set(change.status);
		if (change.planId !== undefined) this.planId.set(change.planId);
		if (change.customerId !== undefined) this.customerId.set(change.customerId);
		this.list.restart();
	}

	/** Empty while the plans are read, and for one that was removed since. */
	protected planOf(id: ID): string {
		return this.planNames.answer()?.get(id)?.name ?? '–';
	}

	/** Nothing while the customers are read, and for a person who may not see them. */
	protected customerOf(id: ID): string | null {
		return this.customerNames.answer()?.get(id) ?? null;
	}

	/** Names a subscription whose customer has no name here, so that its link still says which one it opens. */
	protected shortId(id: ID): string {
		return id.slice(0, 8);
	}

	private readNames(items: ISubscription[]): void {
		this.planNames.start(this.lookup.plans(items.map((item) => item.planId)));
		this.customerNames.start(this.lookup.customers(items.map((item) => item.customerId)));
	}

	/** Another organization has other plans and customers, so nothing is narrowed to the ones before. */
	private startAfresh(): void {
		this.planId.set(null);
		this.customerId.set(null);
		this.planNames.clear();
		this.customerNames.clear();
		this.planChoices.set([]);
		this.customerChoices.set([]);
		this.plansRead.start(this.api.allPlans(), (plans) =>
			this.planChoices.set(plans.map(({ id, name }) => ({ value: id, label: name })))
		);
		this.letters.next('');
	}
}
