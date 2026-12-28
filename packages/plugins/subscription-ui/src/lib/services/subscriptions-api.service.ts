import { HttpClient, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { EMPTY, expand, map, Observable, scan } from 'rxjs';
import { ID, IPagination } from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import {
	IPlanBody,
	IPlanChangeBody,
	IPlanChangeOutcome,
	IRunOperation,
	IRunPreview,
	IRunRequest,
	IRunStarted,
	ISubscription,
	ISubscriptionCycle,
	ISubscriptionPlan,
	ISubscriptionQuery,
	IUpcomingBilling
} from '../models/subscription.model';
import { IPageOf } from '../common/paged-list';
import { PLANS_READ } from '../subscription-ui.constants';
import { SubscriptionAccessService } from './subscription-access.service';

const SUBSCRIPTIONS = `${API_PREFIX}/subscriptions`;
const PLANS = `${API_PREFIX}/subscription-plans`;
const CYCLES = `${API_PREFIX}/subscription-billings`;
const OPERATIONS = `${API_PREFIX}/operations`;

/** The type a billing run has among the operations of the platform. */
const RUN_OPERATION = 'SUBSCRIPTION_BILLING_RUN';

/** The subscription a change is made to, with the version the person saw. */
type SeenSubscription = Pick<ISubscription, 'id' | 'version'>;

/** What was left empty is not sent, so that the API takes its own default. */
function stated<T extends object>(body: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(body).filter(([, value]) => value !== undefined && value !== null && value !== '')
	) as Partial<T>;
}

/**
 * The routes of the subscriptions API (`@gauzy/plugin-subscription`): `/subscriptions`, `/subscription-plans` and
 * `/subscription-billings`, and the billing runs among `/operations`. The first three answer 404 while
 * `FEATURE_SUBSCRIPTION` is off, and all of them 403 without the permission of the route.
 *
 * Every change of a subscription names the version it was decided on (`If-Match`), and is refused with 409 when
 * somebody changed the subscription meanwhile.
 */
@Injectable({ providedIn: 'root' })
export class SubscriptionsApiService {
	private readonly http = inject(HttpClient);
	private readonly access = inject(SubscriptionAccessService);

	// ------------------------------------------------------------ plans

	plans({
		skip,
		take,
		isActive,
		currency
	}: IPageOf & { isActive?: boolean; currency?: string }): Observable<IPagination<ISubscriptionPlan>> {
		// The list hands this text to the database as it is, and only PostgreSQL reads `true` as a boolean. Every
		// database the API runs on compares 1 and 0.
		const offered = isActive === undefined ? undefined : Number(isActive);
		return this.http.get<IPagination<ISubscriptionPlan>>(PLANS, {
			params: toParams({
				where: { ...this.access.scope(), ...stated({ isActive: offered, currency }) },
				order: { name: 'ASC', id: 'ASC' },
				take,
				...(skip ? { skip } : {})
			})
		});
	}

	/** Every plan, for a field that offers them: page by page, each answer with all that were read so far. */
	allPlans(narrowed: { isActive?: boolean; currency?: string } = {}): Observable<ISubscriptionPlan[]> {
		const page = (skip: number) =>
			this.plans({ ...narrowed, skip, take: PLANS_READ }).pipe(map(({ items }) => ({ skip, items })));
		return page(0).pipe(
			expand(({ skip, items }) => (items.length < PLANS_READ ? EMPTY : page(skip + PLANS_READ))),
			scan((all, { items }) => [...all, ...items], [] as ISubscriptionPlan[])
		);
	}

	plan(id: ID): Observable<ISubscriptionPlan> {
		return this.http.get<ISubscriptionPlan>(`${PLANS}/${id}`);
	}

	createPlan(plan: IPlanBody): Observable<ISubscriptionPlan> {
		return this.http.post<ISubscriptionPlan>(PLANS, { ...stated(plan), ...this.owner() });
	}

	/** Changes the fields of a plan that are named; one that was emptied is sent as nothing, which clears it. */
	updatePlan(id: ID, plan: Partial<IPlanBody>): Observable<ISubscriptionPlan> {
		return this.http.put<ISubscriptionPlan>(`${PLANS}/${id}`, { ...plan, ...this.owner() });
	}

	// ------------------------------------------------------------ subscriptions

	subscriptions({ skip, take, ...narrowed }: ISubscriptionQuery): Observable<IPagination<ISubscription>> {
		return this.http.get<IPagination<ISubscription>>(SUBSCRIPTIONS, {
			params: toParams({
				where: { ...this.access.scope(), ...stated(narrowed) },
				order: { createdAt: 'DESC' },
				take,
				...(skip ? { skip } : {})
			})
		});
	}

	/** One subscription with its lines and its billing history. */
	subscription(id: ID): Observable<ISubscription> {
		return this.http.get<ISubscription>(`${SUBSCRIPTIONS}/${id}`);
	}

	/** What the next bill comes to; nothing for a subscription that will not bill again as it stands. */
	upcoming(id: ID): Observable<IUpcomingBilling | null> {
		return this.http
			.get<IUpcomingBilling | null>(`${SUBSCRIPTIONS}/${id}/upcoming-billing`)
			.pipe(map((answer) => (answer?.amount ? answer : null)));
	}

	activate(seen: SeenSubscription): Observable<ISubscription> {
		return this.change(seen, 'activate', {});
	}

	pause(seen: SeenSubscription, body: { until?: string; reason?: string }): Observable<ISubscription> {
		return this.change(seen, 'pause', stated(body));
	}

	resume(seen: SeenSubscription): Observable<ISubscription> {
		return this.change(seen, 'resume', {});
	}

	/** Ends a subscription, at once or when the period it paid for is over. */
	cancel(seen: SeenSubscription, body: { immediate: boolean; reason?: string }): Observable<ISubscription> {
		return this.change(seen, 'cancel', stated(body));
	}

	undoCancellation(seen: SeenSubscription): Observable<ISubscription> {
		return this.change(seen, 'undo-cancellation', {});
	}

	expire(seen: SeenSubscription, reason?: string): Observable<ISubscription> {
		return this.change(seen, 'expire', stated({ reason }));
	}

	changePlan(seen: SeenSubscription, body: IPlanChangeBody, key: string): Observable<IPlanChangeOutcome> {
		return this.change(seen, 'plan', stated(body), key);
	}

	// ------------------------------------------------------------ billing periods

	/** Records that the money of a period arrived; now, unless an earlier moment is named. */
	payCycle(id: ID, paidAt?: string): Observable<ISubscriptionCycle> {
		return this.http.post<ISubscriptionCycle>(`${CYCLES}/${id}/pay`, stated({ paidAt }));
	}

	waiveCycle(id: ID, reason: string): Observable<ISubscriptionCycle> {
		return this.http.post<ISubscriptionCycle>(`${CYCLES}/${id}/waive`, { reason });
	}

	/** Records that the money of a period was given back. */
	refundCycle(id: ID): Observable<ISubscriptionCycle> {
		return this.http.post<ISubscriptionCycle>(`${CYCLES}/${id}/refund`, {});
	}

	// ------------------------------------------------------------ billing runs

	/** What a run would bill, cancel and expire. Nothing is changed. */
	previewRun(request: IRunRequest): Observable<IRunPreview> {
		return this.http.post<IRunPreview>(`${SUBSCRIPTIONS}/billing-run/preview`, stated(request));
	}

	/** Starts a run and answers at once; the run goes on as an operation. */
	startRun(request: IRunRequest, key: string): Observable<IRunStarted> {
		const headers = new HttpHeaders({ 'Idempotency-Key': key });
		return this.http.post<IRunStarted>(
			`${SUBSCRIPTIONS}/billing-run`,
			{ ...stated(request), async: true },
			{ headers }
		);
	}

	/** The runs of the organization, the newest first. */
	runs({ skip, take }: IPageOf): Observable<IPagination<IRunOperation>> {
		return this.http.get<IPagination<IRunOperation>>(OPERATIONS, {
			params: toParams({
				type: RUN_OPERATION,
				aggregateId: this.access.scope().organizationId,
				take,
				...(skip ? { skip } : {})
			})
		});
	}

	/** One run with its steps, which tell how far it is. */
	run(id: ID): Observable<IRunOperation> {
		return this.http.get<IRunOperation>(`${OPERATIONS}/${id}`);
	}

	private change<T>(seen: SeenSubscription, action: string, body: object, key?: string): Observable<T> {
		const headers = new HttpHeaders({
			'If-Match': `"${seen.version}"`,
			...(key ? { 'Idempotency-Key': key } : {})
		});
		return this.http.post<T>(`${SUBSCRIPTIONS}/${seen.id}/${action}`, body, { headers });
	}

	/** The organization a plan belongs to; its routes require it in the body. */
	private owner(): { organizationId: ID } {
		return { organizationId: this.access.scope().organizationId };
	}
}
