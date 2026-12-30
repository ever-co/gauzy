import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbButtonModule, NbDialogService } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { map, Observable } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { monthKey } from '../../common/billing-months';
import { dayAfter, dayOf, endOfDay, startOfDay } from '../../common/day';
import { pageRead } from '../../common/page-read';
import { ChangeName, questionWords, REASON_OPTIONAL, REASON_REQUIRED } from '../../common/questions';
import {
	CycleAction,
	cycleActions,
	endsWithPeriod,
	SubscriptionAction,
	subscriptionActions
} from '../../common/subscription-actions';
import { nextBillOf, stateNote } from '../../common/subscription-status';
import { BillingHeatMapComponent } from '../../components/billing-heat-map/billing-heat-map.component';
import { askBefore, IAnswer } from '../../components/shared/subscription-action-dialog.component';
import { SubscriptionNoticeComponent } from '../../components/shared/subscription-notice.component';
import { SubscriptionPagerComponent } from '../../components/shared/subscription-pager.component';
import { SubscriptionStatusComponent } from '../../components/shared/subscription-status.component';
import {
	IPlanChangeOutcome,
	ISubscription,
	ISubscriptionCycle,
	ISubscriptionPlan,
	IUpcomingBilling
} from '../../models/subscription.model';
import { SubscriptionAccessService } from '../../services/subscription-access.service';
import { SubscriptionFormatService } from '../../services/subscription-format.service';
import { SubscriptionLookupService } from '../../services/subscription-lookup.service';
import { SubscriptionsApiService } from '../../services/subscriptions-api.service';
import { PAGE_SIZE, SUBSCRIPTIONS_LINK } from '../../subscription-ui.constants';
import { ChangePlanDialogComponent } from './change-plan-dialog.component';

/** What the last change did, in words. */
interface IOutcome {
	key: string;
	params?: Record<string, unknown>;
}

/** The words of an action: `undoCancellation` is `UNDO_CANCELLATION`. */
function wordsOf(action: SubscriptionAction | CycleAction): string {
	return action.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase();
}

/**
 * One subscription: who it is for, what it bills, what became of every bill, and what may be done with it next. Every
 * change is made from a dialog, on the version of the subscription shown here.
 */
@Component({
	selector: 'ngx-subscription-detail',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		BillingHeatMapComponent,
		NbButtonModule,
		RouterLink,
		SubscriptionNoticeComponent,
		SubscriptionPagerComponent,
		SubscriptionStatusComponent,
		TranslatePipe
	],
	templateUrl: './subscription-detail.component.html',
	styleUrl: './subscription-detail.component.scss'
})
export class SubscriptionDetailComponent {
	private readonly access = inject(SubscriptionAccessService);
	private readonly api = inject(SubscriptionsApiService);
	private readonly dialogs = inject(NbDialogService);
	private readonly lookup = inject(SubscriptionLookupService);
	protected readonly format = inject(SubscriptionFormatService);

	protected readonly home = SUBSCRIPTIONS_LINK;
	protected readonly pageSize = PAGE_SIZE;
	protected readonly noteOf = stateNote;
	protected readonly wordsOf = wordsOf;

	private readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('id') as ID)));
	protected readonly read = pageRead<ISubscription>();
	private readonly upcomingRead = pageRead<IUpcomingBilling | null>();
	private readonly customerRead = pageRead<ReadonlyMap<ID, string>>();
	private readonly planRead = pageRead<ReadonlyMap<ID, ISubscriptionPlan>>();
	private readonly variantRead = pageRead<ReadonlyMap<ID, string>>();
	/** The subscription as the page last showed it, for a dialog that is still open when a later read was refused. */
	private last!: ISubscription;

	protected readonly outcome = signal<IOutcome | null>(null);
	protected readonly upcoming = computed(() => this.upcomingRead.answer());
	protected readonly actions = computed(() => {
		const record = this.read.answer();
		return record ? subscriptionActions(record, this.access.holds(PermissionsEnum.SUBSCRIPTIONS_EDIT)) : [];
	});

	/** The month the billing history is narrowed to, as `2026-03`. */
	protected readonly month = signal<string | null>(null);
	protected readonly offset = signal(0);
	private readonly cycles = computed(() => this.read.answer()?.billings ?? []);
	protected readonly history = computed(() => {
		const month = this.month();
		return month ? this.cycles().filter((cycle) => monthKey(cycle.periodStart) === month) : this.cycles();
	});
	protected readonly shownHistory = computed(() => this.history().slice(this.offset(), this.offset() + PAGE_SIZE));

	constructor() {
		effect(() => {
			if (!this.id() || !this.access.organizationId()) return;
			untracked(() => {
				[this.read, this.upcomingRead, this.customerRead, this.planRead, this.variantRead].forEach((one) =>
					one.clear()
				);
				this.outcome.set(null);
				this.pickMonth(null);
				this.load();
			});
		});
	}

	protected load(): void {
		this.read.start(this.api.subscription(this.id() as ID), (record) => {
			this.last = record;
			// What the next bill came to was said of the subscription as it was before.
			this.upcomingRead.clear();
			this.upcomingRead.start(this.api.upcoming(record.id));
			this.customerRead.start(this.lookup.customers([record.customerId]));
			this.planRead.start(this.lookup.plans([record.planId, record.metadata?.scheduledPlanChange?.planId]));
			this.variantRead.start(this.lookup.variants((record.items ?? []).map((item) => item.variantId)));
		});
	}

	/** The day of the next bill where the API did not say; it may also have said that none comes. */
	protected nextBillOn(record: ISubscription): string | null {
		const { loading, refusal } = this.upcomingRead;
		return loading() || refusal() ? nextBillOf(record) : null;
	}

	protected customer(record: ISubscription): string | null {
		return this.customerRead.answer()?.get(record.customerId) ?? null;
	}

	protected plan(id: ID | null | undefined): ISubscriptionPlan | null {
		return this.planRead.answer()?.get(id ?? '') ?? null;
	}

	protected item(variantId: ID): string | null {
		return this.variantRead.answer()?.get(variantId) ?? null;
	}

	/** A plan change that waits for the next period. */
	protected scheduled(record: ISubscription): { plan: string; date: string } | null {
		const change = record.metadata?.scheduledPlanChange;
		if (!change?.planId) return null;
		return {
			plan: this.plan(change.planId)?.name ?? '–',
			date: this.format.day(change.effectiveAt ?? record.currentPeriodEnd)
		};
	}

	protected waivedReason(cycle: ISubscriptionCycle): string | null {
		const reason = cycle.metadata?.waivedReason;
		return typeof reason === 'string' ? reason : null;
	}

	protected cycleActions(cycle: ISubscriptionCycle): CycleAction[] {
		return cycleActions(cycle, this.access.mayBill());
	}

	protected pickMonth(month: string | null): void {
		this.month.set(month);
		this.offset.set(0);
	}

	/** The month the history is narrowed to, in words. */
	protected monthName(month: string): string {
		const [year, number] = month.split('-').map(Number);
		return this.format.month(year, number - 1);
	}

	protected start(action: SubscriptionAction): void {
		const changes: Record<SubscriptionAction, () => void> = {
			activate: () => this.ask('ACTIVATE', () => this.api.activate(this.seen())),
			resume: () => this.ask('RESUME', () => this.api.resume(this.seen())),
			undoCancellation: () =>
				this.ask('UNDO_CANCELLATION', () => this.api.undoCancellation(this.seen()), {
					params: () => ({ date: this.format.day(this.seen().currentPeriodEnd) })
				}),
			changePlan: () => this.changePlan(),
			pause: () => this.pause(),
			cancel: () => this.cancel(),
			expire: () =>
				this.ask('EXPIRE', ({ text }) => this.api.expire(this.seen(), text), { text: REASON_OPTIONAL })
		};
		changes[action]();
	}

	protected startOn(cycle: ISubscriptionCycle, action: CycleAction): void {
		const params = {
			amount: this.format.money(cycle.amount, cycle.currency),
			period: this.format.period(cycle.periodStart, cycle.periodEnd)
		};
		const today = new Date();
		const changes: Record<CycleAction, () => void> = {
			pay: () =>
				this.ask('PAY', ({ day }) => this.api.payCycle(cycle.id, endOfDay(day, new Date())), {
					params,
					day: { labelKey: 'SUBSCRIPTIONS.ACTIONS.PAY.DAY', value: dayOf(today), max: dayOf(today) }
				}),
			waive: () =>
				this.ask('WAIVE', ({ text }) => this.api.waiveCycle(cycle.id, text), { params, text: REASON_REQUIRED }),
			refund: () => this.ask('REFUND', () => this.api.refundCycle(cycle.id), { params })
		};
		changes[action]();
	}

	private pause(): void {
		this.ask('PAUSE', ({ day, text }) => this.api.pause(this.seen(), { until: startOfDay(day), reason: text }), {
			day: { labelKey: 'SUBSCRIPTIONS.ACTIONS.PAUSE.DAY', min: dayAfter(new Date()) },
			text: REASON_OPTIONAL
		});
	}

	/** Only a subscription that runs has a paid period to finish; any other one ends at once. */
	private cancel(): void {
		const record = this.seen();
		const canWait = record.status === 'ACTIVE' && !endsWithPeriod(record);
		this.ask(
			'CANCEL',
			({ choice, text }) => this.api.cancel(this.seen(), { immediate: choice !== 'PERIOD_END', reason: text }),
			{
				params: () => ({ date: this.format.day(this.seen().currentPeriodEnd) }),
				...(canWait
					? {
							choice: {
								labelKey: 'SUBSCRIPTIONS.ACTIONS.CANCEL.WHEN',
								value: 'PERIOD_END',
								options: [
									{ value: 'PERIOD_END', labelKey: 'SUBSCRIPTIONS.ACTIONS.CANCEL.AT_PERIOD_END' },
									{ value: 'NOW', labelKey: 'SUBSCRIPTIONS.ACTIONS.CANCEL.NOW' }
								]
							}
						}
					: {}),
				text: REASON_OPTIONAL
			}
		);
	}

	private changePlan(): void {
		this.dialogs.open(ChangePlanDialogComponent, {
			context: {
				record: this.seen,
				done: (outcome: IPlanChangeOutcome) => this.finish(this.settled(outcome)),
				refused: () => this.load()
			},
			closeOnBackdropClick: false,
			closeOnEsc: false
		});
	}

	/** What a plan change came to: money asked for, money to be taken off the next bill, or neither. */
	private settled({ net, settlement, currency }: IPlanChangeOutcome): IOutcome {
		return {
			key: `SUBSCRIPTIONS.ACTIONS.CHANGE_PLAN.${settlement}`,
			params: {
				amount: this.format.money(net.replace(/^-/, ''), currency),
				date: this.format.day(this.seen().currentPeriodEnd)
			}
		};
	}

	/** Asks a question, and says what became of it once the change is made. */
	private ask(
		change: ChangeName,
		submit: (answer: IAnswer) => Observable<unknown>,
		{ params, ...fields }: Partial<Pick<Parameters<typeof askBefore>[1], 'params' | 'choice' | 'day' | 'text'>> = {}
	): void {
		askBefore(this.dialogs, {
			...questionWords(change, params),
			...fields,
			submit,
			done: () => this.finish({ key: `SUBSCRIPTIONS.ACTIONS.${change}.DONE` }),
			refused: () => this.load()
		});
	}

	private finish(outcome: IOutcome): void {
		this.outcome.set(outcome);
		this.load();
	}

	private readonly seen = (): ISubscription => this.read.answer() ?? this.last;
}
