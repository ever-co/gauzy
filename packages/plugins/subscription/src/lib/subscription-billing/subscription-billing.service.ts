import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
	DeleteResult,
	EntityManager,
	FindOperator,
	FindOptionsWhere,
	In,
	IsNull,
	LessThan,
	LessThanOrEqual,
	Or,
	Repository
} from 'typeorm';
import { CurrencyCode, DecimalString, ID } from '@gauzy/contracts';
import { IdempotencyService, Money, isUniqueViolation } from '@gauzy/core';
import { ISubscriptionOrderRequest, SubscriptionBillingStatus } from '../subscription.types';
import { currentScope } from '../subscription.scope';
import { normalizeDecimal } from '../subscription.cycle';
import { movedReadOnlyMembers, notWritable, writableOnly } from '../subscription.writable';
import { SubscriptionBilling } from './subscription-billing.entity';
import { MikroOrmSubscriptionBillingRepository } from './repository/mikro-orm-subscription-billing.repository';
import { TypeOrmSubscriptionBillingRepository } from './repository/type-orm-subscription-billing.repository';
import { SubscriptionCrudService } from '../subscription-crud.service';
import { signScheduledChange, verifyScheduledChange } from '../subscription.schedule-signature';

/**
 * The members of a cycle a correction may move (review R4-08): the members the GraphQL
 * `UpdateSubscriptionBillingInput` admits.
 */
export const SUBSCRIPTION_BILLING_WRITABLE_MEMBERS: readonly string[] = ['amount', 'dueAt', 'metadata'];

/**
 * The statuses each settling action may start from (review R4-17). A payment settles a cycle that is due, invoiced or
 * retrying; a waiver forgoes one that has not been paid. Neither re-opens a cycle that was refunded, waived or paid:
 * `pay` turned a `REFUNDED` or `WAIVED` cycle back into `PAID`, and `waive` turned a `PAID` cycle into `WAIVED`,
 * erasing the revenue it recorded.
 */
const PAYABLE_FROM: readonly SubscriptionBillingStatus[] = [
	SubscriptionBillingStatus.PENDING,
	SubscriptionBillingStatus.INVOICED,
	SubscriptionBillingStatus.FAILED
];
const WAIVABLE_FROM: readonly SubscriptionBillingStatus[] = [
	SubscriptionBillingStatus.PENDING,
	SubscriptionBillingStatus.FAILED
];

/**
 * The statuses a billing pass may claim a cycle's charge from: the ones it charges. Every other status already records
 * the period's outcome — an order, a payment, a waiver, a refund — and a pass replays it instead of charging it.
 */
const CHARGEABLE_FROM: readonly SubscriptionBillingStatus[] = [
	SubscriptionBillingStatus.PENDING,
	SubscriptionBillingStatus.FAILED
];

/**
 * How many times an operator's write tries to fence a chargeable cycle whose claim ended between the fence's two
 * statements, before it refuses the write as a charge in flight (`fenceOne`).
 */
const FENCE_ATTEMPTS = 3;

/** A cycle's charge-claim columns as every write that ends the claim leaves them. */
const NO_CHARGE_CLAIM = { chargeClaimToken: null, chargeClaimedAt: null } as const;

/**
 * How many of the order path's own fences one charge claim lasts.
 *
 * The order path fences one attempt with its own idempotency claim on the attempt's key, and lets another caller of
 * that key take it over once the claim has been held for `IdempotencyService.DEFAULT_STALE_LOCK_MS`: by then it treats
 * the call as abandoned. The cycle's claim is taken a little earlier than the order path's — the payer, the discount
 * and the credit are read in between — so it lasts two of those windows: it does not go stale while the order path
 * still fences the attempt unless those reads alone took a whole window. A pass that recovers a stale claim calls the
 * order path with the same attempt key (`SubscriptionService.executeCycle`): the order path answers with the order the
 * earlier call raised, refuses with `ORDER_SUBSCRIPTION_IN_FLIGHT` while that call is still working, or runs the
 * attempt the earlier call abandoned.
 */
const CHARGE_CLAIM_FENCES = 2;

/**
 * @returns How long a charge claim stays live, in milliseconds.
 */
export function chargeClaimWindowMs(): number {
	return CHARGE_CLAIM_FENCES * IdempotencyService.DEFAULT_STALE_LOCK_MS;
}

/**
 * Whether a billing pass is charging a cycle right now: it holds a claim taken less than a window ago.
 *
 * Both claim columns are written together and cleared together; a token without its instant is treated as stale, so a
 * damaged row can still be recovered rather than fenced for good.
 *
 * @param billing The cycle as it was read.
 * @param now The instant to judge the claim at.
 * @returns True while the claim is live.
 */
function holdsLiveChargeClaim(
	billing: Pick<SubscriptionBilling, 'chargeClaimToken' | 'chargeClaimedAt'>,
	now: Date = new Date()
): boolean {
	if (!billing?.chargeClaimToken || !billing.chargeClaimedAt) {
		return false;
	}

	return now.getTime() - new Date(billing.chargeClaimedAt).getTime() < chargeClaimWindowMs();
}

/**
 * The condition a write states to apply only to a cycle no billing pass is charging: no claim, or a stale one.
 *
 * The columns are set and cleared together, so the instant alone answers it, in the statement's own WHERE.
 *
 * @param now The instant to judge a claim at.
 * @returns The condition on `chargeClaimedAt`.
 */
function noLiveChargeClaim(now: Date = new Date()): FindOptionsWhere<SubscriptionBilling> {
	return { chargeClaimedAt: Or(IsNull(), LessThan(new Date(now.getTime() - chargeClaimWindowMs()))) };
}

/**
 * The code a billing pass's write is refused with when the cycle's charge claim is no longer the pass's: it went stale
 * and another pass recovered the cycle. That pass charges under the same attempt key and records the outcome, so the
 * refused pass records nothing (`SubscriptionService.raiseCycleOrder`).
 */
export const CHARGE_CLAIM_LOST = 'SUBSCRIPTION_BILLING_CHARGE_CLAIM_LOST';

/** The refusal of a billing pass's write to a cycle whose charge claim another pass now holds. */
function chargeClaimLost(billing: SubscriptionBilling, action: string): ConflictException {
	return new ConflictException({
		message:
			`${CHARGE_CLAIM_LOST}: billing cycle '${billing.id}' is no longer this billing pass's to record as ${action}; ` +
			`its charge claim went stale and another pass now holds the cycle.`,
		code: CHARGE_CLAIM_LOST,
		details: { subscriptionBillingId: billing.id, status: billing.status }
	});
}

/**
 * The refusal of a billing pass's payment of a cycle another pass has already paid, or null when there is none.
 *
 * Recording a payment on a paid cycle is otherwise a no-op: an operator's payment, or the run's when an operator paid
 * the cycle while its charge was in flight — that payment leaves the cycle without an order, and the run still moves
 * the calendar for it. A paid cycle that carries an order was paid by a billing pass, since only the run writes
 * `orderId`. A pass that meets one has outlived its claim, and the pass that recovered the cycle recorded the charge
 * and finishes it; the late pass is refused, so it does not record the success a second time.
 *
 * @param billing The paid cycle.
 * @param byOperator Whether the payment is an operator's.
 * @returns The refusal, or null when recording the payment again is a no-op.
 */
function paidByAnotherPass(billing: SubscriptionBilling, byOperator: boolean): ConflictException | null {
	return !byOperator && billing.orderId ? chargeClaimLost(billing, 'paid') : null;
}

/** The refusal of an operator's write over a cycle that was restated after the operator read it. */
function cycleRestated(billing: SubscriptionBilling, action: string): ConflictException {
	return new ConflictException({
		message:
			`SUBSCRIPTION_BILLING_CYCLE_RESTATED: billing cycle '${billing.id}' was restated (its amount or period changed) ` +
			`while it was being ${action}; read the cycle again and retry.`,
		code: 'SUBSCRIPTION_BILLING_CYCLE_RESTATED',
		details: { subscriptionBillingId: billing.id, status: billing.status, amount: billing.amount, periodEnd: billing.periodEnd }
	});
}

/**
 * @param billing A cycle as it was read.
 * @returns The tenant and organization it belongs to, carrying only the identifiers it has.
 */
function scopeOf(billing: SubscriptionBilling): { tenantId?: ID; organizationId?: ID } {
	return {
		...(billing.tenantId ? { tenantId: billing.tenantId } : {}),
		...(billing.organizationId ? { organizationId: billing.organizationId } : {})
	};
}

/** The refusal of a hard delete of a cycle that records money billed (doc 13 §11.4). */
function notDeletable(billed: SubscriptionBilling): ConflictException {
	return new ConflictException({
		message:
			`SUBSCRIPTION_BILLING_NOT_DELETABLE: billing cycle '${billed.id}' is ${billed.status} and records money ` +
			`billed, so it is history rather than a schedule entry; retire it with DELETE ` +
			`/subscription-billings/:id/soft instead.`,
		code: 'SUBSCRIPTION_BILLING_NOT_DELETABLE',
		details: {
			subscriptionBillingId: billed.id,
			status: billed.status,
			...(billed.orderId ? { orderId: billed.orderId } : {}),
			attemptCount: Number(billed.attemptCount ?? 0)
		}
	});
}

/**
 * The refusal of an operator's write to a cycle a billing pass is charging right now.
 *
 * The claim may already have ended by the time the refusal is built (it refused the statement, then its pass recorded
 * the outcome), so its instants are reported only when the row still carries them.
 */
function chargeInFlight(billing: SubscriptionBilling, action: string): ConflictException {
	const claimedAt = billing.chargeClaimedAt ? new Date(billing.chargeClaimedAt) : null;

	return new ConflictException({
		message:
			`SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT: billing cycle '${billing.id}' is being charged by a billing pass, so ` +
			`it cannot be ${action} until the charge's outcome is recorded; read the cycle again and retry.`,
		code: 'SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT',
		details: {
			subscriptionBillingId: billing.id,
			status: billing.status,
			...(claimedAt
				? { chargeClaimedAt: claimedAt, claimLiveUntil: new Date(claimedAt.getTime() + chargeClaimWindowMs()) }
				: {})
		}
	});
}

/**
 * The metadata keys an invoiced cycle holds its rights back under until it is paid (R4-05, interim).
 *
 * `RIGHTS_DEFERRED` marks a cycle whose `subscription.renewed` waits for its payment; `ACTIVATION_DEFERRED` marks
 * the one that also converted a trial, whose `subscription.activated` waits too; `RIGHTS_RELEASED_AT` records
 * when the payment released them. Only flags are kept — the events are rebuilt from the cycle's own row when it
 * is paid — so a correction that writes `metadata` cannot make a payment extend a right past the cycle's period.
 */
export const RIGHTS_DEFERRED = 'rightsDeferred';
export const ACTIVATION_DEFERRED = 'activationDeferred';
export const RIGHTS_RELEASED_AT = 'rightsReleasedAt';
/** Why a paid cycle's rights were not put in force: the subscription's status when it was paid (R4-05). */
export const RIGHTS_WITHHELD_FOR = 'rightsWithheldFor';
/**
 * The metadata key an invoiced cycle holds the subscription's calendar back under until it is paid (Q7-W4).
 *
 * A cycle invoiced with it set left the subscription on the period before it: its payment is what moves the
 * calendar onto the cycle's period (`SubscriptionService.payCycle`). A cycle invoiced without it — by a build
 * that rolled the calendar on the invoice — moves nothing when it is paid, because the subscription is already
 * on its period. `CALENDAR_SETTLED_AT` records when the payment moved it.
 */
export const CALENDAR_DEFERRED = 'calendarDeferred';
export const CALENDAR_SETTLED_AT = 'calendarSettledAt';

/**
 * The metadata key a cycle the billing run charged records, with the charge's outcome, what the subscription owes the
 * charge's bookkeeping: the deferred credit the order carried and the plan whose setup fee it carried.
 *
 * It is written in the statement that records the outcome (`markPaid`, `markInvoiced`), so a cycle whose order carried a
 * credit or a setup fee never stands recorded without saying so. The subscription's bookkeeping is applied from it once
 * (`SubscriptionService.finishCycle`): the credit is subtracted from the one still carried, so a credit a later change
 * added is kept, and the subscription records the cycle it applied so nothing is applied twice. The run writes it whole
 * on every outcome, so a value a correction wrote into an uncharged cycle's metadata never stands as the run's.
 */
export const CYCLE_BOOKKEEPING = 'cycleBookkeeping';

/** What a cycle's charge left the subscription to record (`CYCLE_BOOKKEEPING`). */
export interface ICycleBookkeeping {
	/** The deferred credit the order carried, negative, at the storage scale of a money column. */
	credit?: DecimalString;
	/** The plan whose setup fee the order carried. */
	setupFeePlanId?: ID;
}

/**
 * The metadata key a billing pass freezes an attempt's order request under, with the bookkeeping that request leaves,
 * before it calls the order path (`freezeAttempt`).
 *
 * The order path replays an attempt under its key only for the same request (subscription, cycle, amount, period,
 * lines), and answers a different one with `ORDER_SUBSCRIPTION_KEY_REUSED`. A pass that takes over an attempt whose
 * outcome was never recorded — its pass died, or the write recording it failed — therefore resends this request rather
 * than one built from the subscription as it now stands: a line changed meanwhile would otherwise be refused, recorded
 * as a failed charge and charged again under the next attempt's key, and a credit deferred meanwhile would be recorded
 * as consumed by an order that never carried it.
 */
export const ATTEMPT_REQUEST = 'attemptRequest';

/** An attempt's frozen request (`ATTEMPT_REQUEST`). */
export interface IFrozenAttempt {
	/** The attempt it was frozen for: `attemptCount + 1` when the attempt was made. */
	attempt: number;
	/** The order request, as the order path was called with it. */
	request: ISubscriptionOrderRequest;
	/** What that request leaves the subscription to record. */
	bookkeeping: ICycleBookkeeping;
}

/**
 * The metadata keys the service writes on a cycle and decides from: the rights and the calendar an invoice holds back
 * for its payment, what a charge left to record, and an attempt's frozen request. A caller's metadata — a cycle opened
 * or corrected by hand — can neither set nor erase them, and the billing run's own outcome resets them, so no
 * hand-written value stands as one the service wrote.
 */
export const SERVICE_OWNED_CYCLE_KEYS: readonly string[] = [
	RIGHTS_DEFERRED,
	ACTIVATION_DEFERRED,
	RIGHTS_RELEASED_AT,
	RIGHTS_WITHHELD_FOR,
	CALENDAR_DEFERRED,
	CALENDAR_SETTLED_AT,
	CYCLE_BOOKKEEPING,
	ATTEMPT_REQUEST
];

/**
 * @param metadata A cycle's metadata, or a caller's.
 * @param owned True for the service's own keys, false for everything else.
 * @returns The members of one kind.
 */
function metadataPart(metadata: unknown, owned: boolean): Record<string, unknown> {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
		return {};
	}

	return Object.fromEntries(
		Object.entries(metadata as Record<string, unknown>).filter(([key]) => SERVICE_OWNED_CYCLE_KEYS.includes(key) === owned)
	);
}

/** The refusal of a refund of a cycle that holds no payment. */
function notRefundable(billing: SubscriptionBilling): BadRequestException {
	return new BadRequestException(
		`A cycle in status "${billing.status}" cannot be refunded: only a paid cycle has money to give back.`
	);
}

/** The refusal of a settling action from a status it may not start from. */
function invalidTransition(
	billing: SubscriptionBilling,
	action: string,
	from: readonly SubscriptionBillingStatus[]
): BadRequestException {
	return new BadRequestException({
		message:
			`SUBSCRIPTION_BILLING_TRANSITION_INVALID: billing cycle '${billing.id}' is ${billing.status} and cannot be ` +
			`${action}; a cycle is ${action} only from ${from.join(', ')}.`,
		code: 'SUBSCRIPTION_BILLING_TRANSITION_INVALID',
		details: { subscriptionBillingId: billing.id, status: billing.status, allowedFrom: from }
	});
}

/**
 * Locks a cycle's row for the rest of the caller's transaction and reads it as it now stands (Postgres and MySQL; SQLite
 * has a single writer and no row locks), so the row the transaction decides from is the row its write lands on: a
 * billing pass's claim or frozen attempt committed before the lock is seen, and one after it waits for the transaction.
 *
 * The row is read by the locking statement itself (`SELECT ... FOR UPDATE`), not by a plain read after it: under MySQL's
 * REPEATABLE READ a plain read answers from the snapshot the transaction took at its first read, which an activation
 * took when it read this cycle before deciding to move it, so it would not see an attempt frozen since (Copilot).
 *
 * @param manager The transaction's entity manager.
 * @param id The cycle.
 * @returns The cycle as it stands under the lock, or null when the database takes no row lock (or the row is gone).
 */
async function lockedCycleRow(manager: EntityManager, id: ID): Promise<SubscriptionBilling | null> {
	const type = manager.connection?.options?.type;

	if (type !== 'postgres' && type !== 'mysql') {
		return null;
	}

	return await manager.getRepository(SubscriptionBilling).findOne({
		where: { id } as FindOptionsWhere<SubscriptionBilling>,
		lock: { mode: 'pessimistic_write' }
	});
}

/**
 * Whether a condition's value still selects once every `undefined` leaf is left out, as the platform's own guard reads it
 * (`assertCriteriaHasPredicate` in `@gauzy/core`): `null` is a predicate (`IS NULL`), a find operator or a date is one, a
 * nested (relation) object counts only through a leaf of its own, and an array (an OR of conditions) only through a
 * branch that does.
 *
 * @param value A condition's value.
 * @returns True when it selects by something.
 */
function statesPredicate(value: unknown): boolean {
	if (value === undefined) {
		return false;
	}

	if (value === null || value instanceof FindOperator || value instanceof Date) {
		return true;
	}

	if (Array.isArray(value)) {
		return value.some((branch) => statesPredicate(branch));
	}

	if (typeof value === 'object') {
		return Object.values(value as Record<string, unknown>).some((nested) => statesPredicate(nested));
	}

	return true;
}

/**
 * Refuses conditions that state no value for a bulk delete or retirement: `{}`, `{ subscriptionId: undefined }`, a
 * relation with only `undefined` leaves (`{ subscription: { id: undefined } }`), or an OR whose branches state none.
 *
 * Read, they select every cycle in the caller's scope; the base write refused them (the platform's empty-criteria guard),
 * and restricting the write to the rows read would have turned that refusal into a write of all of them (Copilot, cubic).
 *
 * @param criteria The conditions the caller stated.
 * @param action What the write would do, for the refusal.
 * @throws BadRequestException with `SUBSCRIPTION_BILLING_CRITERIA_REQUIRED` when they state none.
 */
function assertStatedCriteria(criteria: object, action: string): void {
	if (!statesPredicate(criteria)) {
		throw new BadRequestException(
			`SUBSCRIPTION_BILLING_CRITERIA_REQUIRED: cycles are ${action} by the conditions that select them, and none were stated.`
		);
	}
}

/**
 * What a frozen attempt is signed for (`freezeAttempt`): the cycle it was frozen on, named apart from the subscriptions a
 * scheduled change is signed for, so neither signature verifies as the other.
 *
 * @param id The cycle.
 * @returns The subject the signature binds.
 */
function attemptSubject(id: ID): string {
	return `subscription_billing.attemptRequest:${String(id)}`;
}

/**
 * Whether a cycle records money billed.
 *
 * Every status past `PENDING` does — an order was raised, a payment settled or failed, a refund or a waiver was
 * decided — and so does a `PENDING` cycle an order, a charge attempt or a payment has already touched, including an
 * attempt frozen for the order path whose outcome was never recorded (its order may exist). Only a `PENDING` cycle none
 * of those reached is a schedule entry that holds no money history.
 */
function recordsBilledMoney(billing: SubscriptionBilling): boolean {
	return (
		billing.status !== SubscriptionBillingStatus.PENDING ||
		!!billing.orderId ||
		Number(billing.attemptCount ?? 0) > 0 ||
		!!billing.paidAt ||
		!!billing.metadata?.[ATTEMPT_REQUEST]
	);
}

/**
 * The billing ledger: one row per cycle, and the attempt history on it.
 *
 * The service owns the two writes that make a billing run safe to retry.
 *
 * **A period's row is created before the work starts**, so a crash between the two leaves a row that
 * says the period was owed rather than no evidence at all. `createPending` therefore treats the
 * unique `(subscriptionId, periodStart)` violation as an answer rather than as a failure: it returns
 * the row that is already there, which is exactly what a second worker racing the first needs to see.
 *
 * **Every attempt is recorded on the same row**, so a cycle's history is the row's own
 * `attemptCount`, `lastError` and `nextRetryAt`. A separate failure table would allow the two to
 * disagree about how many times a customer was charged.
 */
@Injectable()
export class SubscriptionBillingService extends SubscriptionCrudService<SubscriptionBilling> {
	private readonly logger = new Logger(SubscriptionBillingService.name);

	constructor(
		readonly typeOrmSubscriptionBillingRepository: TypeOrmSubscriptionBillingRepository,
		readonly mikroOrmSubscriptionBillingRepository: MikroOrmSubscriptionBillingRepository
	) {
		super(typeOrmSubscriptionBillingRepository, mikroOrmSubscriptionBillingRepository);
	}

	/**
	 * Opens the row for a cycle, or returns the one that already exists for it.
	 *
	 * @param input The subscription, the period, the amount and the instant the cycle becomes payable.
	 * @returns The row, whether it was created by this call or by an earlier one.
	 * @throws BadRequestException when the period is empty or the amount is negative.
	 */
	public async createPending(input: {
		subscriptionId: ID;
		periodStart: Date;
		periodEnd: Date;
		amount: DecimalString | number;
		currency: CurrencyCode;
		dueAt?: Date;
		metadata?: Record<string, unknown>;
	}): Promise<SubscriptionBilling> {
		const { subscriptionId, periodStart, periodEnd, currency } = input;

		if (!(periodStart instanceof Date) || !(periodEnd instanceof Date) || periodEnd.getTime() <= periodStart.getTime()) {
			throw new BadRequestException(
				'SUBSCRIPTION_BILLING_PERIOD_INVALID: a billing period must end after it starts.'
			);
		}

		const amount = this.normalizeAmount(input.amount, currency);

		const existing = await this.findByPeriod(subscriptionId, periodStart);

		if (existing) {
			return existing;
		}

		try {
			return await super.create({
				subscriptionId,
				periodStart,
				periodEnd,
				amount,
				currency,
				status: SubscriptionBillingStatus.PENDING,
				dueAt: input.dueAt ?? periodStart,
				attemptCount: 0,
				// A cycle opened by hand (`POST /subscription-billings`) carries none of the service's own keys.
				metadata: input.metadata === undefined ? undefined : metadataPart(input.metadata, false),
				...currentScope()
			} as any);
		} catch (error) {
			if (!isUniqueViolation(error)) {
				throw error;
			}

			// Two workers reached the same period at the same instant. The loser reads the winner's
			// row and does nothing further, which is what keeps one period to one charge.
			const raced = await this.findByPeriod(subscriptionId, periodStart);

			if (!raced) {
				throw error;
			}

			return raced;
		}
	}

	/**
	 * Claims a cycle's charge for one billing pass, before the pass calls the order path.
	 *
	 * The claim is one conditional statement — the shortest transaction there is, and no row lock outlives it, so none is
	 * held across the external call: it writes a token only this pass knows, and the instant, on a cycle that is still
	 * `PENDING` or `FAILED` and that no other pass is charging. While it is live, an operator's `pay` or `waive`, a
	 * correction, a deletion and a reschedule refuse the cycle (`SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT`), so none of them
	 * can settle or move a cycle whose money is being taken. The write that records the attempt's outcome ends it
	 * (`markPaid`, `markInvoiced`, `markFailed`), and `releaseChargeClaim` ends a claim whose attempt recorded nothing.
	 *
	 * A claim older than `chargeClaimWindowMs()` is stale — its pass died, or is still waiting on a call the order path
	 * no longer fences — and this statement takes it over. The pass that does charges under the same attempt number, so
	 * the order path's own idempotency decides what the earlier call left: its order, a call still in flight, or nothing.
	 *
	 * @param id The cycle.
	 * @returns The claim's token and the cycle as it now stands; a null token when the cycle is settled or another pass
	 * holds a live claim on it.
	 */
	public async claimCharge(id: ID): Promise<{ token: string | null; billing: SubscriptionBilling }> {
		const before = await this.findOneScoped(id);
		const token = randomUUID();
		const now = new Date();
		const claimed = await this.writeIf(
			id,
			{ status: In([...CHARGEABLE_FROM]), ...noLiveChargeClaim(now) },
			async () => null,
			{ chargeClaimToken: token, chargeClaimedAt: now }
		);
		const billing = await this.findOneScoped(id);

		if (!claimed?.affected) {
			return { token: null, billing };
		}

		if (before.chargeClaimToken && !holdsLiveChargeClaim(before, now)) {
			this.logger.warn(
				`Subscription billing cycle ${id}: recovered a stale charge claim taken at ` +
					`${new Date(before.chargeClaimedAt ?? 0).toISOString()}; the order path decides what its attempt left.`
			);
		}

		return { token, billing };
	}

	/**
	 * Ends a charge claim whose attempt recorded no outcome on the cycle.
	 *
	 * Only the claim the token names is cleared: a pass whose stale claim another pass recovered leaves the recovering
	 * pass's claim in place.
	 *
	 * @param id The cycle.
	 * @param token The token `claimCharge` handed the pass.
	 * @returns True when the claim was still this pass's and is now cleared.
	 */
	public async releaseChargeClaim(id: ID, token: string): Promise<boolean> {
		const released = await this.writeIf(id, { chargeClaimToken: token }, async () => null, { ...NO_CHARGE_CLAIM });

		return !!released?.affected;
	}

	/**
	 * Records that a cycle produced an order.
	 *
	 * **The rights it holds back are recorded in the same statement (R4-05).** An invoiced cycle has an order
	 * and no money, so the rights of its period wait for its payment; writing the flags with the status means
	 * no payment can ever see the cycle `INVOICED` without them, which a second write after this one allowed.
	 *
	 * The same statement ends the charge claim (`claimCharge`): the attempt's outcome is recorded, so nothing is in
	 * flight any longer. A billing pass names its claim, and the invoice is recorded only while the claim is still the
	 * pass's and the cycle is still one a pass charges: an invoice that comes back after the claim went stale neither
	 * clears the claim of the pass that recovered the cycle nor writes `INVOICED` over a cycle an operator settled since.
	 *
	 * @param id The cycle.
	 * @param orderId The order it produced.
	 * @param amount The amount actually billed, when it differs from the opened one.
	 * @param deferred The rights the cycle holds back until it is paid, and whether they include the activation
	 * of the trial it converts.
	 * @param chargeClaim The token of the billing pass recording its own charge.
	 * @param bookkeeping What the order left the subscription to record (`CYCLE_BOOKKEEPING`), written with the status.
	 * @returns The updated cycle.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_CLAIM_LOST` when the pass no longer holds the claim
	 * it names, or BadRequestException with `SUBSCRIPTION_BILLING_TRANSITION_INVALID` when the cycle was settled since.
	 */
	public async markInvoiced(
		id: ID,
		orderId: ID,
		amount?: DecimalString,
		deferred?: { activation: boolean; calendar?: boolean },
		chargeClaim?: string,
		bookkeeping?: ICycleBookkeeping,
		operationId?: ID
	): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id);
		const patch = {
			orderId,
			status: SubscriptionBillingStatus.INVOICED,
			...(chargeClaim ? { operationId: operationId ?? null } : {}),
			amount: amount ? this.normalizeAmount(amount, billing.currency) : billing.amount,
			lastError: null,
			...NO_CHARGE_CLAIM,
			...(deferred || bookkeeping
				? {
						metadata: {
							// The run's own outcome starts the service's keys afresh: a cycle it charges was `PENDING` or
							// `FAILED`, and none of them is the run's on such a cycle.
							...(chargeClaim ? metadataPart(billing.metadata, false) : billing.metadata ?? {}),
							...(deferred
								? {
										[RIGHTS_DEFERRED]: true,
										...(deferred.activation ? { [ACTIVATION_DEFERRED]: true } : {}),
										...(deferred.calendar ? { [CALENDAR_DEFERRED]: true } : {})
								  }
								: {}),
							...(bookkeeping ? { [CYCLE_BOOKKEEPING]: { ...bookkeeping } } : {})
						}
				  }
				: {})
		};

		if (chargeClaim) {
			await this.writeIf(
				id,
				{ status: In([...CHARGEABLE_FROM]), chargeClaimToken: chargeClaim },
				async () => {
					const current = await this.findOneScoped(id);

					// Still chargeable, or already carrying an order (only the run writes `orderId`): either way the pass
					// that recovered this pass's claim holds the cycle, and records and finishes it. A cycle settled
					// without an order is an operator's decision, which the run keeps.
					return CHARGEABLE_FROM.includes(current.status as SubscriptionBillingStatus) || current.orderId
						? chargeClaimLost(current, 'invoiced')
						: invalidTransition(current, 'invoiced', CHARGEABLE_FROM);
				},
				patch
			);
		} else {
			await super.update(id, patch as any);
		}

		return await this.findOneScoped(id);
	}

	/**
	 * Records that a cycle's money arrived.
	 *
	 * `paidAt` is non-null exactly when a cycle is `PAID`, which is what makes the pair assert what
	 * the other says rather than merely accompany it.
	 *
	 * **An operator's payment is refused while a billing pass is charging the cycle** (`claimCharge`), with
	 * `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT`: recorded then, it settled a cycle whose money the pass was taking, and the
	 * conflict was only noticed after the charge. The condition rides in the statement, so a pass that claims the cycle
	 * after the read below is not paid over. The billing run's own payment names its claim and is recorded only while
	 * the claim is still the pass's, in the statement that ends it: a pass whose claim went stale and was recovered is
	 * refused with `SUBSCRIPTION_BILLING_CHARGE_CLAIM_LOST` and leaves the recovering pass's fence in place — that pass
	 * charges under the same attempt key, so the order path hands it this charge's order to record.
	 *
	 * @param id The cycle.
	 * @param options The instant the payment settled, the order it settled and the attempt count; `chargeClaim` is the
	 * token of the billing pass recording its own charge, and `bookkeeping` what its order left the subscription to
	 * record (`CYCLE_BOOKKEEPING`), written with the payment.
	 * @returns The updated cycle.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when an operator pays a cycle a pass is
	 * charging, or with `SUBSCRIPTION_BILLING_CHARGE_CLAIM_LOST` when the pass that names a claim no longer holds it.
	 */
	public async markPaid(
		id: ID,
		options: {
			paidAt?: Date;
			orderId?: ID;
			attemptCount?: number;
			chargeClaim?: string;
			bookkeeping?: ICycleBookkeeping;
			operationId?: ID;
		} = {}
	): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id);
		const byOperator = !options.chargeClaim;

		// A cycle that is already paid is settled: recording its payment again is a no-op, not a refusal. The billing
		// run reaches here when an operator recorded the payment while the run's own charge was in flight, and a
		// refusal there would be read as a failed charge and turned into a retry - a second charge (Greptile).
		if (billing.status === SubscriptionBillingStatus.PAID) {
			const lost = paidByAnotherPass(billing, byOperator);

			if (lost) {
				throw lost;
			}

			return billing;
		}

		if (!PAYABLE_FROM.includes(billing.status as SubscriptionBillingStatus)) {
			throw invalidTransition(billing, 'paid', PAYABLE_FROM);
		}

		// A pass charging the cycle right now, or one that sent an attempt to the order path and was cut off before
		// recording its outcome (`ATTEMPT_REQUEST`): that attempt's order may exist, and the next pass recovers it under
		// the same key. Paid by hand meanwhile, the cycle settled a period whose money the order path may have taken.
		if (byOperator && (holdsLiveChargeClaim(billing) || this.holdsUnrecordedAttempt(billing))) {
			throw chargeInFlight(billing, 'paid');
		}

		const refusal = async () => {
			const current = await this.findOneScoped(id);

			if (current.status === SubscriptionBillingStatus.PAID) {
				return paidByAnotherPass(current, byOperator);
			}

			if (!PAYABLE_FROM.includes(current.status as SubscriptionBillingStatus)) {
				return invalidTransition(current, 'paid', PAYABLE_FROM);
			}

			// Still payable, so what refused the write was a claim: a pass charging the cycle (for an operator), or the
			// pass that recovered the cycle after this pass's claim went stale (for the run).
			return byOperator ? chargeInFlight(current, 'paid') : chargeClaimLost(current, 'paid');
		};

		if (byOperator && CHARGEABLE_FROM.includes(billing.status as SubscriptionBillingStatus)) {
			await this.settleFenced(id, 'paid', refusal, (current) => ({
				status: SubscriptionBillingStatus.PAID,
				paidAt: options.paidAt ?? new Date(),
				orderId: options.orderId ?? current.orderId,
				attemptCount: options.attemptCount ?? current.attemptCount,
				nextRetryAt: null,
				lastError: null
			}));

			return await this.findOneScoped(id);
		}

		await this.writeIf(
			id,
			{
				status: In([...PAYABLE_FROM]),
				...(byOperator ? noLiveChargeClaim() : { chargeClaimToken: options.chargeClaim })
			},
			refusal,
			{
				status: SubscriptionBillingStatus.PAID,
				paidAt: options.paidAt ?? new Date(),
				orderId: options.orderId ?? billing.orderId,
				...(byOperator ? {} : { operationId: options.operationId ?? null }),
				attemptCount: options.attemptCount ?? billing.attemptCount,
				nextRetryAt: null,
				lastError: null,
				...NO_CHARGE_CLAIM,
				// The run's own payment starts the service's keys afresh, as its invoice does (`markInvoiced`): a hand-written
				// calendar or rights marker would otherwise keep the cycle from moving the calendar it paid for.
				...(byOperator
					? {}
					: {
							metadata: {
								...metadataPart(billing.metadata, false),
								[CYCLE_BOOKKEEPING]: { ...(options.bookkeeping ?? {}) }
							}
					  })
			} as any
		);

		return await this.findOneScoped(id);
	}

	/**
	 * Freezes the request a billing pass is about to send the order path for an attempt, with the bookkeeping it leaves
	 * (`ATTEMPT_REQUEST`), so a pass that takes the attempt over resends it unchanged.
	 *
	 * Written only while the pass still holds the charge claim it names, so no correction can land between the freeze
	 * and the call, and a pass that lost its claim freezes nothing.
	 *
	 * @param id The cycle.
	 * @param chargeClaim The token of the claim the pass holds.
	 * @param frozen The attempt, its request and its bookkeeping.
	 * @returns True when the attempt is frozen; false when the claim is no longer the pass's.
	 */
	public async freezeAttempt(id: ID, chargeClaim: string, frozen: IFrozenAttempt): Promise<boolean> {
		const billing = await this.findOneScoped(id);
		const written = await this.writeIf(
			id,
			{ status: In([...CHARGEABLE_FROM]), chargeClaimToken: chargeClaim },
			async () => null,
			{
				metadata: {
					...(billing.metadata ?? {}),
					// Signed for this cycle: the key could be written through a caller's metadata before it was reserved
					// (`SERVICE_OWNED_CYCLE_KEYS`), and a pass resends what it holds to the order path, payer included, so
					// only a request this service froze is trusted (`frozenAttemptOf`).
					[ATTEMPT_REQUEST]: { ...frozen, signature: signScheduledChange(attemptSubject(id), frozen) }
				}
			}
		);

		return !!written?.affected;
	}

	/**
	 * Drops a frozen attempt the order path refused as not the attempt's own (`ORDER_SUBSCRIPTION_KEY_REUSED`: an earlier
	 * call under the same key raised its order on other terms). The request frozen here is not the one the order path
	 * holds, so it neither shows that order nor can recover it: left in place, every later pass would resend it and be
	 * refused, and no operator could settle the cycle (`holdsUnrecordedAttempt`). Written only while the pass still holds
	 * the claim it names.
	 *
	 * @param id The cycle.
	 * @param chargeClaim The token of the claim the pass holds.
	 */
	public async unfreezeAttempt(id: ID, chargeClaim: string): Promise<void> {
		const billing = await this.findOneScoped(id);

		if (!billing.metadata?.[ATTEMPT_REQUEST]) {
			return;
		}

		const metadata: Record<string, unknown> = { ...billing.metadata };

		delete metadata[ATTEMPT_REQUEST];

		await this.writeIf(id, { chargeClaimToken: chargeClaim }, async () => null, { metadata });
	}

	/**
	 * Whether a cycle a pass charges carries an attempt sent to the order path whose outcome was never recorded: its
	 * order may exist, and the next pass recovers it under the same key (`frozenAttemptOf`).
	 *
	 * @param billing The cycle.
	 * @returns True while that attempt stands.
	 */
	public holdsUnrecordedAttempt(billing: SubscriptionBilling): boolean {
		return (
			CHARGEABLE_FROM.includes(billing?.status as SubscriptionBillingStatus) &&
			!!this.frozenAttemptOf(billing, (billing.attemptCount ?? 0) + 1)
		);
	}

	/**
	 * The request an attempt was frozen with, when the cycle's frozen attempt is the one about to be made.
	 *
	 * An attempt whose outcome was recorded moved the attempt count (`markFailed`) or settled the cycle, so a frozen
	 * request from it no longer matches; only a takeover of the same attempt reads one back.
	 *
	 * @param billing The cycle, as the pass claimed it.
	 * @param attempt The attempt about to be made: `attemptCount + 1`.
	 * @returns The frozen attempt, its period instants restored to dates, or null.
	 */
	public frozenAttemptOf(billing: SubscriptionBilling, attempt: number): IFrozenAttempt | null {
		const frozen = billing?.metadata?.[ATTEMPT_REQUEST] as (IFrozenAttempt & { signature?: string }) | undefined;

		if (!frozen?.request || Number(frozen.attempt) !== attempt) {
			return null;
		}

		// Only a request this service froze on this cycle (`freezeAttempt`): one a caller's metadata wrote before the key
		// was reserved carries no signature that verifies, and is neither resent nor held against an operator.
		if (!verifyScheduledChange(attemptSubject(billing.id), frozen)) {
			return null;
		}

		return {
			attempt,
			request: {
				...frozen.request,
				periodStart: new Date(frozen.request.periodStart),
				periodEnd: new Date(frozen.request.periodEnd)
			},
			bookkeeping: frozen.bookkeeping ?? {}
		};
	}

	/**
	 * What a cycle the billing run charged left the subscription to record (`CYCLE_BOOKKEEPING`).
	 *
	 * @param billing The cycle.
	 * @returns The credit its order carried and the plan whose setup fee it carried, empty when it carried neither; null
	 * for a cycle whose outcome was recorded before the run wrote them, which says nothing either way.
	 */
	public bookkeepingOf(billing: SubscriptionBilling): ICycleBookkeeping | null {
		const recorded = billing?.metadata?.[CYCLE_BOOKKEEPING] as ICycleBookkeeping | undefined;

		if (!recorded || typeof recorded !== 'object') {
			return null;
		}

		return {
			...(typeof recorded.credit === 'string' ? { credit: recorded.credit } : {}),
			...(recorded.setupFeePlanId ? { setupFeePlanId: recorded.setupFeePlanId } : {})
		};
	}

	/**
	 * Whether a cycle still holds the rights of its period back (R4-05).
	 *
	 * The flags are written by `markInvoiced` and cleared by `releaseDeferredRights` alone.
	 *
	 * @param billing The cycle.
	 * @returns True when its `subscription.renewed` waits for its payment.
	 */
	public holdsDeferredRights(billing: SubscriptionBilling): boolean {
		return billing?.metadata?.[RIGHTS_DEFERRED] === true;
	}

	/**
	 * Whether a cycle that holds its rights back also holds back the activation of the trial it converted.
	 *
	 * @param billing The cycle.
	 * @returns True when its `subscription.activated` waits for its payment.
	 */
	public holdsDeferredActivation(billing: SubscriptionBilling): boolean {
		return this.holdsDeferredRights(billing) && billing?.metadata?.[ACTIVATION_DEFERRED] === true;
	}

	/**
	 * Whether a cycle ever held rights back, released or not: a cycle invoiced unpaid whose payment came later.
	 *
	 * @param billing The cycle.
	 * @returns True when the cycle's rights were, or still are, waiting for its payment.
	 */
	public heldRights(billing: SubscriptionBilling): boolean {
		return this.holdsDeferredRights(billing) || typeof billing?.metadata?.[RIGHTS_RELEASED_AT] === 'string';
	}

	/**
	 * Whether a cycle still holds the subscription's calendar back until it is paid (Q7-W4).
	 *
	 * @param billing The cycle.
	 * @returns True when its payment is what moves the subscription onto its period.
	 */
	public holdsDeferredCalendar(billing: SubscriptionBilling): boolean {
		return billing?.metadata?.[CALENDAR_DEFERRED] === true;
	}

	/**
	 * Whether a cycle's calendar is its payment's to move, released or not: a cycle invoiced unpaid, whose payment
	 * moves the subscription onto its period (Q7-W4, `SubscriptionService.payCycle`), not the billing run.
	 *
	 * @param billing The cycle.
	 * @returns True when the cycle held, or still holds, the subscription's calendar for its payment.
	 */
	public heldCalendar(billing: SubscriptionBilling): boolean {
		return this.holdsDeferredCalendar(billing) || typeof billing?.metadata?.[CALENDAR_SETTLED_AT] === 'string';
	}

	/**
	 * Records that a cycle's payment settled the calendar it held back, so it is never moved twice (Q7-W4).
	 *
	 * The row is read again right before the write, and a cycle that no longer holds the calendar is left as it
	 * is: of two payments racing, the second reaches here after the first has cleared the flag and writes nothing
	 * over the metadata the first one (and the rights release after it) wrote.
	 *
	 * @param id The cycle.
	 * @returns The updated cycle.
	 */
	public async releaseDeferredCalendar(id: ID): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id);

		if (!this.holdsDeferredCalendar(billing)) {
			return billing;
		}

		const metadata: Record<string, unknown> = { ...(billing.metadata ?? {}) };

		delete metadata[CALENDAR_DEFERRED];
		metadata[CALENDAR_SETTLED_AT] = new Date().toISOString();

		await super.update(id, { metadata } as any);

		return await this.findOneScoped(id);
	}

	/**
	 * Records that a cycle's payment released the rights it held back, so they are never released twice.
	 *
	 * @param id The cycle.
	 * @param options Why the rights were withheld instead, when the subscription had ended by the payment.
	 * @returns The updated cycle.
	 */
	public async releaseDeferredRights(id: ID, options: { withheldFor?: string } = {}): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id);
		const metadata: Record<string, unknown> = { ...(billing.metadata ?? {}) };

		delete metadata[RIGHTS_DEFERRED];
		delete metadata[ACTIVATION_DEFERRED];
		metadata[RIGHTS_RELEASED_AT] = new Date().toISOString();

		if (options.withheldFor) {
			metadata[RIGHTS_WITHHELD_FOR] = options.withheldFor;
		}

		await super.update(id, { metadata } as any);

		return await this.findOneScoped(id);
	}

	/**
	 * Records a failed attempt and when the next one is owed.
	 *
	 * A billing pass recording its own attempt names its charge claim (`claimCharge`), and the attempt is recorded only
	 * while that claim is still the pass's — in the same statement, which also ends it. A pass whose claim went stale
	 * and was recovered by another pass records nothing: the cycle is that pass's now, and a failure written over it
	 * would move the attempt count, so the next attempt's order key, under a charge still in flight. Nor is a failure
	 * written over a cycle an operator settled once the claim had gone stale.
	 *
	 * @param id The cycle.
	 * @param options How many attempts it has now used, why it failed, and when to try again; `chargeClaim` is the
	 * token of the billing pass recording its own attempt.
	 * @returns The updated cycle, or null when the stated claim is no longer the pass's and nothing was recorded.
	 */
	public async markFailed(
		id: ID,
		options: { attemptCount: number; error: string; nextRetryAt?: Date | null; orderId?: ID; chargeClaim?: string; operationId?: ID }
	): Promise<SubscriptionBilling | null> {
		const patch = {
			status: SubscriptionBillingStatus.FAILED,
			...(options.chargeClaim ? { operationId: options.operationId ?? null } : {}),
			attemptCount: options.attemptCount,
			lastError: options.error,
			nextRetryAt: options.nextRetryAt ?? null,
			orderId: options.orderId ?? undefined,
			paidAt: null
		};

		if (options.chargeClaim) {
			const recorded = await this.writeIf(id, { chargeClaimToken: options.chargeClaim }, async () => null, {
				...patch,
				...NO_CHARGE_CLAIM
			});

			if (!recorded?.affected) {
				return null;
			}
		} else {
			await super.update(id, patch as any);
		}

		return await this.findOneScoped(id);
	}

	/**
	 * Records that a cycle was deliberately not charged.
	 *
	 * Refused while a billing pass is charging the cycle (`claimCharge`), as an operator's payment is: a waiver recorded
	 * then forgave a period whose money was being taken. The condition rides in the statement, which also clears a stale
	 * claim, so the waived cycle carries none.
	 *
	 * The waiver writes the cycle's metadata back with its reason, from the row it read, so the statement is also
	 * predicated on the cycle's amount and period end being the ones it read. A restatement that commits in between
	 * (`restateUnsettled`, which moves the amount, the period end and the `gross`/`discount` it keeps in the metadata)
	 * refuses the waiver with `SUBSCRIPTION_BILLING_CYCLE_RESTATED`, rather than the waiver keeping the new amount beside
	 * the old gross and discount.
	 *
	 * @param id The cycle.
	 * @param options Why, and any note kept beside it.
	 * @returns The updated cycle.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when a pass is charging the cycle, or with
	 * `SUBSCRIPTION_BILLING_CYCLE_RESTATED` when the cycle was restated after it was read.
	 */
	public async markWaived(id: ID, options: { reason: string; note?: string } = { reason: '' }): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id);
		// The amount and period end the operator's decision was read on, taken now.
		const read = { amount: String(billing.amount), periodEnd: new Date(billing.periodEnd) };

		if (!WAIVABLE_FROM.includes(billing.status as SubscriptionBillingStatus)) {
			throw invalidTransition(billing, 'waived', WAIVABLE_FROM);
		}

		// As for a payment (`markPaid`): a waiver of a cycle whose attempt may have an order forgave money taken.
		if (holdsLiveChargeClaim(billing) || this.holdsUnrecordedAttempt(billing)) {
			throw chargeInFlight(billing, 'waived');
		}

		const refusal = async () => {
			const current = await this.findOneScoped(id);

			if (!WAIVABLE_FROM.includes(current.status as SubscriptionBillingStatus)) {
				return invalidTransition(current, 'waived', WAIVABLE_FROM);
			}

			// Still waivable: what refused the write was a pass's claim, or a restatement since the read.
			return holdsLiveChargeClaim(current) ? chargeInFlight(current, 'waived') : cycleRestated(current, 'waived');
		};

		await this.settleFenced(
			id,
			'waived',
			refusal,
			(current) => ({
				status: SubscriptionBillingStatus.WAIVED,
				paidAt: null,
				nextRetryAt: null,
				metadata: {
					...(current.metadata ?? {}),
					waivedReason: options.reason,
					...(options.note ? { waivedNote: options.note } : {})
				}
			}),
			// The waiver is of the cycle the operator read: one restated since (`restateUnsettled`) is refused, read again
			// under the fence, which no restatement can pass while it holds.
			(current) =>
				String(current.amount) === read.amount && new Date(current.periodEnd).getTime() === read.periodEnd.getTime()
					? null
					: cycleRestated(current, 'waived'),
			{ amount: read.amount, periodEnd: read.periodEnd }
		);

		return await this.findOneScoped(id);
	}

	/**
	 * Writes an operator's settlement of a cycle a pass could charge (`PENDING`, `FAILED`) under a fence against the
	 * billing run, as a correction is written (`update`).
	 *
	 * A check of the row read before the write is not enough (Greptile, CodeRabbit): an operator could read the cycle
	 * before a pass froze an attempt (`freezeAttempt`), and settle it after that pass raised the order, failed to record
	 * its outcome and released its claim — a payment or waiver over money the order path took, which the next pass could
	 * no longer recover. The cycle's charge claim is taken for the settlement (`claimCharge`), the row is read again under
	 * it, an attempt whose outcome was never recorded refuses the settlement, and the write is conditional on the claim's
	 * token and ends it.
	 *
	 * @param id The cycle.
	 * @param action What the settlement does, for the refusal.
	 * @param refusal Decides, on the row as it now stands, why the cycle could not be claimed or written, or answers null
	 * when the state it reached is the outcome the operator wanted.
	 * @param patch The columns the settlement writes, built from the row read under the fence.
	 * @param guard Refuses the settlement on the row read under the fence, when the operator's decision no longer holds.
	 * @param condition What else the write is predicated on.
	 * @returns True when the settlement was written.
	 */
	private async settleFenced(
		id: ID,
		action: string,
		refusal: () => Promise<Error | null>,
		patch: (current: SubscriptionBilling) => Record<string, unknown>,
		guard: (current: SubscriptionBilling) => Error | null = () => null,
		condition: FindOptionsWhere<SubscriptionBilling> = {}
	): Promise<boolean> {
		const fence = await this.claimCharge(id);

		if (!fence.token) {
			const refused = await refusal();

			if (refused) {
				throw refused;
			}

			return false;
		}

		let written = false;

		try {
			if (this.holdsUnrecordedAttempt(fence.billing)) {
				throw chargeInFlight(fence.billing, action);
			}

			const refused = guard(fence.billing);

			if (refused) {
				throw refused;
			}

			const result = await this.writeIf(
				id,
				{ ...condition, status: In([...CHARGEABLE_FROM]), chargeClaimToken: fence.token } as FindOptionsWhere<SubscriptionBilling>,
				refusal,
				{ ...patch(fence.billing), ...NO_CHARGE_CLAIM } as any
			);

			written = !!result?.affected;

			return written;
		} finally {
			if (!written) {
				try {
					await this.releaseChargeClaim(id, fence.token);
				} catch (error) {
					this.logger.warn(
						`Subscription billing cycle ${id}: the fence of an operator's settlement was not released ` +
							`(${(error as Error)?.message ?? error}); it goes stale.`
					);
				}
			}
		}
	}

	/**
	 * Moves a cycle nothing has billed yet onto another period.
	 *
	 * A subscription created pending carries the cycle of the period it would have started with, and
	 * its first period starts when it is activated (`SubscriptionService.activate`). The cycle moves with
	 * that period, rather than staying behind as a `PENDING` row nothing bills — which a revenue or a
	 * dunning report reads as an unpaid cycle for good. Only a cycle that records no money billed moves:
	 * `PENDING`, with no order and no attempt. Any other is answered unchanged.
	 *
	 * @param id The cycle.
	 * @param period The period it now covers.
	 * @param manager The caller's transaction, when the move is one of its writes (the activation's).
	 * @returns The cycle, moved or as it was.
	 * @throws BadRequestException when the period is empty.
	 */
	public async reschedulePending(
		id: ID,
		period: { start: Date; end: Date },
		manager?: EntityManager
	): Promise<SubscriptionBilling> {
		if (period.end.getTime() <= period.start.getTime()) {
			throw new BadRequestException(
				'SUBSCRIPTION_BILLING_PERIOD_INVALID: a billing period must end after it starts.'
			);
		}

		// Every statement on the caller's transaction when there is one: a read on a second connection waits
		// for one the transaction may be holding (a pool of one never frees it). The row is locked first, so the read is
		// the row the write lands on: an attempt a pass froze and abandoned after the caller read the cycle is seen here.
		const scoped = await this.findOneScoped(id, manager);
		const billing = (manager ? await lockedCycleRow(manager, id) : null) ?? scoped;

		// A cycle a pass is charging right now (`claimCharge`) is being billed for the period it covers, so it stays there;
		// so does one sent to the order path whose outcome was never recorded (its order names this period).
		if (
			billing.status !== SubscriptionBillingStatus.PENDING ||
			billing.orderId ||
			billing.attemptCount ||
			holdsLiveChargeClaim(billing) ||
			this.holdsUnrecordedAttempt(billing)
		) {
			return billing;
		}

		// Predicated on the cycle still billing nothing, so a charge that reached it after the read above
		// is never moved off the period it was charged for. Losing that race leaves the cycle where the
		// charge put it, which is the answer for a cycle that records money billed.
		await this.writeIf(
			id,
			{ status: SubscriptionBillingStatus.PENDING, orderId: IsNull(), attemptCount: 0, ...noLiveChargeClaim() },
			async () => null,
			{ periodStart: period.start, periodEnd: period.end, dueAt: period.start },
			this.cyclesOn(manager)
		);

		return await this.findOneScoped(id, manager);
	}

	/**
	 * Restates a cycle nothing has settled for a change that takes hold as the cycle's period opens: its end, when the
	 * change moves the cadence, and the amount, gross and discount the period is now priced at.
	 *
	 * A change scheduled from the next period is applied by the cycle that opens that period, and the retry of an
	 * attempt that failed is such a cycle as well: the subscription stays `ACTIVE` through the dunning schedule, so a
	 * change can be scheduled after the first attempt. The row has to describe the period the change opens, or the
	 * order, the row and the calendar the cycle advances would describe different periods and amounts.
	 *
	 * One write, on the transaction that applies the change, predicated on the cycle still being unsettled. A payment or
	 * a waiver that reached the row first makes it match nothing, and the refusal rolls the change back with it. One
	 * that read the row before this commits finds the restated amount, and records the payment over it (a waiver is
	 * predicated on the amount it read, and is refused instead: `markWaived`).
	 *
	 * The write is also predicated on the charge claim (`claimCharge`): a billing pass names the claim it holds on the
	 * cycle and restates it only while the claim is still its own, and a write that names none restates only a cycle no
	 * pass is charging. Either way a cycle whose money another pass is taking is not restated under it.
	 *
	 * @param id The cycle.
	 * @param values The end of its period on the new cadence (when it moves), and what the period is priced at.
	 * @param manager The caller's transaction, which a refusal rolls back.
	 * @param chargeClaim The token of the billing pass restating the cycle it holds.
	 * @returns The cycle as it stands.
	 * @throws ConflictException when the cycle was settled meanwhile, or another pass holds its charge claim.
	 */
	public async restateUnsettled(
		id: ID,
		values: { periodEnd?: Date; amount: DecimalString; pricing: { gross: DecimalString; discount: DecimalString } },
		manager: EntityManager,
		chargeClaim?: string
	): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id, manager);
		const metadata = (billing.metadata ?? {}) as Record<string, unknown>;

		await this.writeIf(
			id,
			{ status: In([...CHARGEABLE_FROM]), ...this.heldBy(chargeClaim) },
			async () => {
				const current = await this.findOneScoped(id, manager);

				if (!CHARGEABLE_FROM.includes(current.status as SubscriptionBillingStatus)) {
					return new ConflictException(
						'SUBSCRIPTION_BILLING_CYCLE_SETTLED: the billing cycle was settled while a scheduled plan change was being applied to it.'
					);
				}

				// Still unsettled: the claim is not the writer's, or the row already held these values (MySQL reports such a
				// row as not affected).
				return this.holdsClaim(current, chargeClaim) ? null : this.claimRefusal(current, chargeClaim, 'restated');
			},
			{
				...(values.periodEnd ? { periodEnd: values.periodEnd } : {}),
				amount: this.normalizeAmount(values.amount, billing.currency),
				metadata: { ...metadata, ...values.pricing }
			},
			this.cyclesOn(manager)
		);

		return await this.findOneScoped(id, manager);
	}

	/**
	 * Records what a retry charges on a cycle nothing has settled.
	 *
	 * A retry prices the period when it runs, as a first attempt does: the lines as they stand then, and a change
	 * scheduled for the period that took hold at that attempt. The row an earlier attempt wrote keeps the amount that
	 * attempt priced unless it is restated here, and `markPaid` keeps whatever the row says, so a cycle settled on the
	 * retry would record, return and announce another amount than the one its order charged. Predicated on the cycle
	 * still being unsettled: a cycle settled meanwhile keeps its amount, and the retry stops before it charges it.
	 *
	 * Predicated on the charge claim as `restateUnsettled` is: the retry reprices the cycle only while it still holds
	 * the claim it names.
	 *
	 * @param billing The cycle as read.
	 * @param amount What the retry charges.
	 * @param pricing The gross amount and the discount the charge was priced from.
	 * @param chargeClaim The token of the billing pass repricing the cycle it holds.
	 * @returns The cycle as it stands.
	 * @throws ConflictException when the cycle was settled meanwhile, or another pass holds its charge claim.
	 */
	public async repriceUnsettled(
		billing: SubscriptionBilling,
		amount: DecimalString,
		pricing: { gross: DecimalString; discount: DecimalString },
		chargeClaim?: string
	): Promise<SubscriptionBilling> {
		// Read again, and refused when settled, before anything is compared: a payment or a waiver recorded since the
		// cycle read the row (after a change restated it, for one) leaves a row whose price may already match, and
		// answering it as unsettled would have the retry charge a period that is paid.
		const current = await this.findOneScoped(billing.id);

		if (![SubscriptionBillingStatus.PENDING, SubscriptionBillingStatus.FAILED].includes(current.status)) {
			throw new ConflictException(
				'SUBSCRIPTION_BILLING_CYCLE_SETTLED: the billing cycle was settled while its retry was being priced, so it is not charged again.'
			);
		}

		// Checked before the price is compared too: a retry that finds the price unchanged charges next, and it may do so
		// only while it still holds the claim it names.
		if (!this.holdsClaim(current, chargeClaim)) {
			throw this.claimRefusal(current, chargeClaim, 'repriced');
		}

		const restated = this.normalizeAmount(amount, current.currency);
		const metadata = (current.metadata ?? {}) as Record<string, unknown>;

		if (
			current.amount === restated &&
			metadata['gross'] === pricing.gross &&
			metadata['discount'] === pricing.discount
		) {
			return current;
		}

		await this.writeIf(
			billing.id,
			{ status: In([...CHARGEABLE_FROM]), ...this.heldBy(chargeClaim) },
			async () => {
				const latest = await this.findOneScoped(billing.id);

				if (!CHARGEABLE_FROM.includes(latest.status as SubscriptionBillingStatus)) {
					return new ConflictException(
						'SUBSCRIPTION_BILLING_CYCLE_SETTLED: the billing cycle was settled while its retry was being priced, so it is not charged again.'
					);
				}

				// Still unsettled: the statement matched nothing either because the claim is not this pass's, or because it
				// wrote the values the row already held (MySQL reports such a row as not affected).
				return this.holdsClaim(latest, chargeClaim) ? null : this.claimRefusal(latest, chargeClaim, 'repriced');
			},
			{ amount: restated, metadata: { ...metadata, ...pricing } }
		);

		return await this.findOneScoped(billing.id);
	}

	/**
	 * The claim condition of a write to an unsettled cycle: the claim the billing pass names, or, for a write that names
	 * none, no pass charging the cycle at all.
	 *
	 * @param chargeClaim The token of the billing pass making the write.
	 * @returns The condition.
	 */
	private heldBy(chargeClaim?: string): FindOptionsWhere<SubscriptionBilling> {
		return chargeClaim ? { chargeClaimToken: chargeClaim } : noLiveChargeClaim();
	}

	/**
	 * @param billing The cycle as it now stands.
	 * @param chargeClaim The token of the billing pass making the write.
	 * @returns Whether the write's claim condition still holds for the cycle.
	 */
	private holdsClaim(billing: SubscriptionBilling, chargeClaim?: string): boolean {
		return chargeClaim ? billing.chargeClaimToken === chargeClaim : !holdsLiveChargeClaim(billing);
	}

	/**
	 * The refusal of a write to an unsettled cycle that the claim condition refused.
	 *
	 * @param billing The cycle as it now stands.
	 * @param chargeClaim The token of the billing pass making the write.
	 * @param action What the write does to the cycle.
	 * @returns `SUBSCRIPTION_BILLING_CHARGE_CLAIM_LOST` for a pass, `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` for anyone else.
	 */
	private claimRefusal(billing: SubscriptionBilling, chargeClaim: string | undefined, action: string): ConflictException {
		return chargeClaim ? chargeClaimLost(billing, action) : chargeInFlight(billing, action);
	}

	/**
	 * Records that a paid cycle was refunded.
	 *
	 * @param id The cycle.
	 * @param note Why it was refunded.
	 * @returns The updated cycle.
	 */
	public async markRefunded(id: ID, note?: string): Promise<SubscriptionBilling> {
		const billing = await this.findOneScoped(id);

		if (billing.status !== SubscriptionBillingStatus.PAID) {
			throw notRefundable(billing);
		}

		await this.writeIf(
			id,
			{ status: SubscriptionBillingStatus.PAID },
			async () => notRefundable(await this.findOneScoped(id)),
			{
				status: SubscriptionBillingStatus.REFUNDED,
				metadata: { ...(billing.metadata ?? {}), refundNote: note }
			}
		);

		return await this.findOneScoped(id);
	}

	/**
	 * @param subscriptionId The subscription to read the history of.
	 * @param manager The caller's transaction, when the read is one of its statements.
	 * @returns Its cycles, newest period first.
	 */
	public async findForSubscription(subscriptionId: ID, manager?: EntityManager): Promise<SubscriptionBilling[]> {
		return await this.cyclesOn(manager).find({
			where: {
				subscriptionId,
				...currentScope()
			},
			order: { periodStart: 'DESC' }
		});
	}

	/**
	 * @param subscriptionId The subscription.
	 * @param periodStart The period start that identifies the cycle.
	 * @param manager The caller's transaction, when the read is one of its statements.
	 * @returns The cycle, or null when the period has never been billed.
	 */
	public async findByPeriod(
		subscriptionId: ID,
		periodStart: Date,
		manager?: EntityManager
	): Promise<SubscriptionBilling | null> {
		return await this.cyclesOn(manager).findOne({
			where: {
				subscriptionId,
				periodStart,
				...currentScope()
			}
		});
	}

	/**
	 * Reads the open invoices of a set of subscriptions: the cycles a billing pass checks its candidates against, so a
	 * subscription whose calendar waits on one is not selected (Q7-W4, `SubscriptionService.findDue`).
	 *
	 * @param subscriptionIds The subscriptions.
	 * @returns Their `INVOICED` cycles.
	 */
	public async findInvoicedFor(subscriptionIds: ID[]): Promise<SubscriptionBilling[]> {
		if (!subscriptionIds.length) {
			return [];
		}

		return await this.typeOrmSubscriptionBillingRepository.find({
			where: {
				subscriptionId: In(subscriptionIds),
				status: SubscriptionBillingStatus.INVOICED,
				...currentScope()
			}
		});
	}

	/**
	 * Records the billing run that billed a cycle, so the run's outcome per subscription is read from its cycles. Only
	 * `operationId` is written: the cycle's status, amount and charge claim are the cycle's own.
	 *
	 * @param id The cycle the run billed.
	 * @param operationId The run, as the core operation it is recorded as.
	 * @returns True when a cycle of the caller's organization was stamped.
	 */
	public async recordRunOf(id: ID, operationId: ID): Promise<boolean> {
		const recorded = await this.writeIf(id, {}, async () => null, { operationId });

		return !!recorded.affected;
	}

	/**
	 * Removes a cycle outright, but only one that records no money billed.
	 *
	 * `DELETE /subscription-billings/:id` reached the generic hard delete, while doc 13 §11.4 names
	 * `subscription_billing` in its "soft delete only; no hard delete through the API" row: a cycle is the record of
	 * money billed, and destroying it loses the history a revenue report, a dunning pass and a dispute all read
	 * (handover 2026-09-20 §7.65 item 23 (d)). The route, its permission and its answer are unchanged; what it may
	 * still remove is a cycle nothing has billed yet — a `PENDING` row with no order, no attempt and no payment,
	 * which is a schedule entry rather than a record of money. Anything else is refused with
	 * `SUBSCRIPTION_BILLING_NOT_DELETABLE`, and `DELETE /subscription-billings/:id/soft` retires it while keeping the
	 * history. The refusal is made here, below the route, so any caller of the generic delete is held to it.
	 *
	 * The cycles are read through the base class's own scope, the one its DELETE runs in, so every cycle the DELETE can
	 * reach is checked; a cycle that is not the caller's is left to the base class, which answers it exactly as before.
	 * Each chargeable one is fenced against the billing run until the DELETE lands (`fencedAgainstCharges`).
	 *
	 * @param criteria The cycle, or the conditions that select the cycles to remove.
	 * @param options The inherited options, forwarded to the base class.
	 * @returns The delete result, as the base class answers it.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_NOT_DELETABLE` when a selected cycle records money billed, or
	 * with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when a billing pass is charging one.
	 */
	public async delete(criteria: ID | FindOptionsWhere<SubscriptionBilling>, options?: any): Promise<DeleteResult> {
		const where = typeof criteria === 'string' ? { id: criteria } : { ...(criteria ?? {}) };

		if (typeof criteria !== 'string') {
			assertStatedCriteria(where, 'deleted');
		}

		// Read through the base class's own scope, the one its DELETE runs in, so every cycle the DELETE can reach is
		// checked and fenced - a tenant admin reaches every organization of the tenant, not only the selected one.
		const cycles = await this.find({ where: where as FindOptionsWhere<SubscriptionBilling> });
		const billed = cycles.find(recordsBilledMoney);

		if (billed) {
			throw notDeletable(billed);
		}

		if (!cycles.length) {
			// A single cycle is left to the base class, which answers it as it always did. Conditions that selected nothing
			// delete nothing: evaluated again by the DELETE, they could reach a cycle opened since, which no fence covers.
			return typeof criteria === 'string'
				? super.delete(criteria as any, options)
				: ({ raw: [], affected: 0 } as DeleteResult);
		}

		// A schedule entry a pass is charging, or starts charging after the read above, is about to record money billed:
		// each one is fenced against the billing run until the DELETE lands, and read again under the fence.
		return this.fencedAgainstCharges(cycles, 'deleted', async (fenced) => {
			const billedMeanwhile = fenced.find(recordsBilledMoney);

			if (billedMeanwhile) {
				throw notDeletable(billedMeanwhile);
			}

			// Only the cycles read and fenced above (Copilot): the conditions evaluated again by the DELETE would also reach
			// a cycle opened and claimed after the read, during its gateway call.
			return super.delete(
				typeof criteria === 'string'
					? (criteria as any)
					: ({ ...where, id: In(fenced.map((cycle) => cycle.id)) } as any),
				options
			);
		});
	}

	/**
	 * Retires a cycle (`DELETE /subscription-billings/:id`, `DELETE …/:id/soft`, `softDeleteSubscriptionBilling`).
	 *
	 * Any cycle may be retired, settled history included, but not one a billing pass is charging right now: retired then,
	 * it left every read while the pass took the money, and the pass could no longer record what it took. A cycle a pass
	 * could charge is fenced for the retirement (`fencedAgainstCharges`), so a pass that claims it first refuses the
	 * retirement with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT`, and no pass can start charging it before the retirement
	 * lands. A cycle that is not the caller's is left to the base class, which answers it as it always did.
	 *
	 * @param id The cycle.
	 * @param options The inherited find options.
	 * @param saveOptions The inherited save options.
	 * @returns The retired cycle.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when a billing pass is charging it.
	 */
	public async softRemove(id: ID, options?: any, saveOptions?: any): Promise<SubscriptionBilling> {
		// The base class's own read, so the cycle fenced is the one its soft removal reaches. The inherited route's rest
		// parameter is not find options, so none are passed. Only a missing row is left to the base class; any other
		// failure of the read is raised, rather than retiring a cycle no fence was taken on.
		const billing = await this.findOneByIdString(id).catch((error: unknown) => {
			if (error instanceof NotFoundException) {
				return null;
			}

			throw error;
		});

		if (!billing) {
			return super.softRemove(id, options, saveOptions);
		}

		return this.fencedAgainstCharges([billing], 'retired', (fenced) => {
			this.assertNoUnrecordedAttempt(fenced, 'retired');

			return super.softRemove(id, options, saveOptions);
		});
	}

	/**
	 * Retires the cycles a criteria selects, fenced against the billing run as `softRemove` is.
	 *
	 * @param criteria The cycle, or the conditions that select the cycles to retire.
	 * @param options The inherited options.
	 * @returns The result, as the base class answers it.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when a billing pass is charging one.
	 */
	public async softDelete(criteria: string | number | FindOptionsWhere<SubscriptionBilling>, options?: any): Promise<any> {
		const selects = typeof criteria === 'object' && criteria !== null;
		const where = selects ? { ...(criteria as FindOptionsWhere<SubscriptionBilling>) } : { id: criteria };

		if (selects) {
			assertStatedCriteria(where, 'retired');
		}

		// The base class's own scope, the one its soft delete runs in.
		const cycles = await this.find({ where: where as FindOptionsWhere<SubscriptionBilling> });

		if (selects && !cycles.length) {
			// Conditions that selected nothing retire nothing, as a delete's (`delete`).
			return { raw: [], affected: 0, generatedMaps: [] };
		}

		return this.fencedAgainstCharges(cycles, 'retired', (fenced) => {
			this.assertNoUnrecordedAttempt(fenced, 'retired');

			// Only the cycles read and fenced above, as a delete's (`delete`).
			return super.softDelete(
				selects ? ({ ...where, id: In(fenced.map((cycle) => cycle.id)) } as any) : (criteria as any),
				options
			);
		});
	}

	/**
	 * Refuses an operator's retirement of a cycle sent to the order path whose outcome was never recorded
	 * (`holdsUnrecordedAttempt`), read under the fence (Greptile, Copilot). Its order may exist, and the next pass recovers
	 * it from the cycle under the attempt's key; retired, the cycle leaves every read (`findByPeriod`), the next pass opens
	 * another one under another key, and the order is never recorded. A settlement refuses it the same way (`settleFenced`).
	 *
	 * @param fenced The cycles, as they stand under the fence.
	 * @param action What the write does to them, for the refusal.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when one carries such an attempt.
	 */
	private assertNoUnrecordedAttempt(fenced: SubscriptionBilling[], action: string): void {
		const stranded = fenced.find((cycle) => this.holdsUnrecordedAttempt(cycle));

		if (stranded) {
			throw chargeInFlight(stranded, action);
		}
	}

	/**
	 * Runs an operator's retirement or deletion of cycles with each one fenced against the billing run.
	 *
	 * Neither is a statement this service writes: the platform's soft removal stamps who retired the row through its
	 * subscriber, and the delete belongs to the base class, so the claim cannot ride in their WHERE as it does in a
	 * payment's or a waiver's. Each cycle a pass could charge (`PENDING`, `FAILED`) is therefore claimed for the write as
	 * a pass claims one it charges (`claimCharge`): a cycle a pass is charging refuses the write with
	 * `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT`, and no pass can start charging a fenced cycle before the write lands.
	 * Settled cycles are not fenced, since no pass charges them. The fences are released afterwards, whatever the write
	 * did; a removed row matches nothing.
	 *
	 * Each fence is written in the tenant and organization the cycle was read in, not the caller's current scope: the
	 * write being fenced is the base class's, which reaches every organization the caller may write to (a tenant
	 * admin's, all of the tenant's), so the fence names exactly the row that write reaches.
	 *
	 * @param cycles The cycles the write selects, as the base class's own scope read them.
	 * @param action What the write does to them, for the refusal.
	 * @param write The write, handed the cycles as they stand under the fence.
	 * @returns What the write answers.
	 */
	private async fencedAgainstCharges<R>(
		cycles: SubscriptionBilling[],
		action: string,
		write: (fenced: SubscriptionBilling[]) => Promise<R>
	): Promise<R> {
		const fences: Array<{ where: FindOptionsWhere<SubscriptionBilling>; token: string }> = [];

		try {
			const fenced: SubscriptionBilling[] = [];

			for (const cycle of cycles) {
				if (!CHARGEABLE_FROM.includes(cycle.status as SubscriptionBillingStatus)) {
					fenced.push(cycle);
					continue;
				}

				const row = { id: cycle.id, ...scopeOf(cycle) } as FindOptionsWhere<SubscriptionBilling>;

				fenced.push(await this.fenceOne(row, cycle, action, fences));
			}

			return await write(fenced);
		} finally {
			for (const fence of fences) {
				try {
					await this.typeOrmSubscriptionBillingRepository.update(
						{ ...fence.where, chargeClaimToken: fence.token } as FindOptionsWhere<SubscriptionBilling>,
						{ ...NO_CHARGE_CLAIM } as any
					);
				} catch (error) {
					this.logger.warn(
						`Subscription billing cycle ${String(fence.where.id)}: the fence of an operator's write was not ` +
							`released (${(error as Error)?.message ?? error}); it goes stale.`
					);
				}
			}
		}
	}

	/**
	 * Fences one cycle for an operator's write (`fencedAgainstCharges`), or refuses the write.
	 *
	 * The claim is one conditional statement; when it matches nothing the row is read again to learn why. A cycle that
	 * is still chargeable with no live claim on it had a claim that ended between the two statements, so the fence is
	 * tried again rather than the write going ahead on a cycle a pass may claim next. Only a cycle settled meanwhile goes
	 * ahead unfenced, since no pass charges it.
	 *
	 * @param row The cycle's id, tenant and organization.
	 * @param cycle The cycle as it was read.
	 * @param action What the write does to it, for the refusal.
	 * @param fences Where a fence taken is recorded, for its release.
	 * @returns The cycle as it stands under the fence.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when a pass holds the cycle.
	 */
	private async fenceOne(
		row: FindOptionsWhere<SubscriptionBilling>,
		cycle: SubscriptionBilling,
		action: string,
		fences: Array<{ where: FindOptionsWhere<SubscriptionBilling>; token: string }>
	): Promise<SubscriptionBilling> {
		for (let attempt = 1; ; attempt += 1) {
			const token = randomUUID();
			const now = new Date();
			const claimed = await this.typeOrmSubscriptionBillingRepository.update(
				{ ...row, status: In([...CHARGEABLE_FROM]), ...noLiveChargeClaim(now) } as FindOptionsWhere<SubscriptionBilling>,
				{ chargeClaimToken: token, chargeClaimedAt: now } as any
			);
			const current = (await this.typeOrmSubscriptionBillingRepository.findOne({ where: row })) ?? cycle;

			if (claimed?.affected) {
				fences.push({ where: row, token });

				return current;
			}

			if (!CHARGEABLE_FROM.includes(current.status as SubscriptionBillingStatus)) {
				return current;
			}

			if (holdsLiveChargeClaim(current, now) || attempt >= FENCE_ATTEMPTS) {
				throw chargeInFlight(current, action);
			}
		}
	}

	/**
	 * Corrects a cycle that has not been charged: its amount, its due date, its metadata (review R4-08).
	 *
	 * `PUT /subscription-billings/:id` and `updateSubscriptionBilling` reach this method, and both say "corrects a cycle
	 * that has not been charged" - but the route wrote `status`, `paidAt`, `attemptCount`, `orderId` and the period
	 * verbatim (`{status:"PAID", paidAt:…}` marked a cycle paid with no order), and neither surface checked the cycle
	 * had not been charged (`{amount:"0"}` on a `PAID` cycle rewrote recorded revenue). The state moves through the
	 * billing run and `pay`/`waive`/`refund`, which write through the base class and are not affected.
	 *
	 * @param id The cycle, or the conditions that select the cycles to correct.
	 * @param partialEntity The members to change.
	 * @returns The update result, as the base class answers it.
	 * @throws BadRequestException with `SUBSCRIPTION_BILLING_FIELD_NOT_WRITABLE` when the write would move a member
	 * other than the amount, the due date or the metadata.
	 * @throws ConflictException with `SUBSCRIPTION_BILLING_SETTLED` when the cycle already records money billed, or with
	 * `SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT` when a billing pass is charging it.
	 */
	public async update(id: any, partialEntity: any): Promise<any> {
		if (typeof id !== 'string') {
			throw notWritable('SUBSCRIPTION_BILLING_FIELD_NOT_WRITABLE', 'a cycle is corrected one at a time, by its id.', {
				criteria: id
			});
		}

		const billing = await this.findOneScoped(id);
		const patch = { ...((partialEntity ?? {}) as Record<string, unknown>) };
		const moved = movedReadOnlyMembers(
			billing as unknown as Record<string, unknown>,
			patch,
			SUBSCRIPTION_BILLING_WRITABLE_MEMBERS
		);

		if (moved.length > 0) {
			throw notWritable(
				'SUBSCRIPTION_BILLING_FIELD_NOT_WRITABLE',
				`${moved.join(', ')} of billing cycle '${id}' ${moved.length === 1 ? 'is' : 'are'} written by the billing ` +
					`run and the pay, waive and refund actions, not by a correction.`,
				{ subscriptionBillingId: id, fields: moved, writable: SUBSCRIPTION_BILLING_WRITABLE_MEMBERS }
			);
		}

		const settled = (current: SubscriptionBilling) =>
			new ConflictException({
				message:
					`SUBSCRIPTION_BILLING_SETTLED: billing cycle '${id}' is ${current.status} and records money billed, so ` +
					`it is history rather than a schedule entry and is no longer corrected.`,
				code: 'SUBSCRIPTION_BILLING_SETTLED',
				details: { subscriptionBillingId: id, status: current.status }
			});

		if (recordsBilledMoney(billing)) {
			throw settled(billing);
		}

		// A pass charging the cycle right now (`claimCharge`) has priced it already: a corrected amount would describe a
		// charge that was never made.
		if (holdsLiveChargeClaim(billing)) {
			throw chargeInFlight(billing, 'corrected');
		}

		// The correction is fenced against the billing run for its write, as a pass claims a cycle it charges
		// (`claimCharge`): a correction writes the whole `metadata` column from the row it read, and without the fence a
		// pass could freeze an attempt (`freezeAttempt`), fail to record its outcome and release its claim between that
		// read and the write, which then erased the frozen request (Copilot). Under the fence the row is read again, and
		// the write is conditional on the fence still being this correction's.
		const fence = await this.claimCharge(id);

		if (!fence.token) {
			throw recordsBilledMoney(fence.billing) ? settled(fence.billing) : chargeInFlight(fence.billing, 'corrected');
		}

		let written = false;

		try {
			const current = fence.billing;

			if (recordsBilledMoney(current)) {
				throw settled(current);
			}

			let correction = writableOnly(patch, SUBSCRIPTION_BILLING_WRITABLE_MEMBERS);

			if (correction['amount'] !== undefined) {
				correction = { ...correction, amount: this.normalizeAmount(correction['amount'] as DecimalString, current.currency) };
			}

			if (correction['metadata'] !== undefined) {
				// The caller's own keys; the service's keys stay as the cycle carries them (`SERVICE_OWNED_CYCLE_KEYS`).
				correction = {
					...correction,
					metadata: { ...metadataPart(correction['metadata'], false), ...metadataPart(current.metadata, true) }
				};
			}

			// The statement is conditional on the cycle still recording no money billed and on the fence, and ends the fence.
			const result = await this.writeIf(
				id,
				{
					status: SubscriptionBillingStatus.PENDING,
					orderId: IsNull(),
					paidAt: IsNull(),
					attemptCount: 0,
					chargeClaimToken: fence.token
				},
				async () => {
					const now = await this.findOneScoped(id);

					return recordsBilledMoney(now) ? settled(now) : chargeInFlight(now, 'corrected');
				},
				{ ...correction, ...NO_CHARGE_CLAIM }
			);

			written = !!result?.affected;

			return result;
		} finally {
			try {
				if (!written) {
					await this.releaseChargeClaim(id, fence.token);
				}
			} catch (error) {
				this.logger.warn(
					`Subscription billing cycle ${id}: the fence of a correction was not released ` +
						`(${(error as Error)?.message ?? error}); it goes stale.`
				);
			}
		}
	}

	/**
	 * Writes a cycle only if it still matches the condition its write was decided on (Greptile).
	 *
	 * The check and the write of a settling action or a correction used to be two statements: a correction could read an
	 * untouched cycle and write its amount after the billing run had charged it, and a `pay` and a `waive` racing on
	 * one cycle could both pass their checks, the second overwriting the first. The condition rides in the statement's
	 * own WHERE, inside the caller's tenant and organization, and a statement that matched no row is answered with the
	 * refusal the caller states, decided on the row as it now stands.
	 *
	 * @param id The cycle.
	 * @param condition The state the write was decided on.
	 * @param refusal Builds the exception for a cycle that no longer matches, or answers null when the state the
	 * cycle reached instead already is the outcome the caller wanted (a payment that landed first).
	 * @param patch The columns to write.
	 * @param cycles Where the write runs: the caller's transaction, or this service's own repository.
	 * @returns The update result.
	 */
	/**
	 * @param manager The caller's transaction, when there is one.
	 * @returns The cycles' repository on that transaction, or this service's own.
	 */
	private cyclesOn(manager?: EntityManager): Repository<SubscriptionBilling> {
		return manager ? manager.getRepository(SubscriptionBilling) : this.typeOrmSubscriptionBillingRepository;
	}

	private async writeIf(
		id: ID,
		condition: FindOptionsWhere<SubscriptionBilling>,
		refusal: () => Promise<Error | null>,
		patch: Record<string, unknown>,
		cycles: Pick<Repository<SubscriptionBilling>, 'update'> = this.typeOrmSubscriptionBillingRepository
	): Promise<{ affected?: number }> {
		const result = await cycles.update(
			{ id, ...currentScope(), ...condition } as FindOptionsWhere<SubscriptionBilling>,
			patch as any
		);

		if (!result?.affected) {
			const refused = await refusal();

			if (refused) {
				throw refused;
			}
		}

		return result;
	}

	/**
	 * Reads a cycle inside the caller's tenant and organization.
	 *
	 * @param id The cycle to read.
	 * @param manager The caller's transaction, when the read is one of its statements.
	 * @returns The cycle.
	 * @throws NotFoundException when it is not the caller's.
	 */
	public async findOneScoped(id: ID, manager?: EntityManager): Promise<SubscriptionBilling> {
		const billing = await this.cyclesOn(manager).findOne({
			where: {
				id,
				...currentScope()
			}
		});

		if (!billing) {
			throw new NotFoundException('The subscription billing cycle was not found.');
		}

		return billing;
	}

	/**
	 * Reads the cycles whose dunning schedule says another attempt is owed.
	 *
	 * Only a `FAILED` row carries a retry instant, which is what makes the scan an index seek: a
	 * cycle that is still in progress, or that has settled, is not a candidate for another charge.
	 *
	 * @param now The instant to compare against.
	 * @param limit How many cycles one pass may take.
	 * @returns The cycles, oldest retry first.
	 */
	public async findDueRetries(now: Date, limit: number = 200): Promise<SubscriptionBilling[]> {
		return await this.typeOrmSubscriptionBillingRepository.find({
			where: {
				status: SubscriptionBillingStatus.FAILED,
				nextRetryAt: LessThanOrEqual(now),
				...currentScope()
			},
			order: { nextRetryAt: 'ASC' },
			take: Math.max(1, Math.trunc(limit))
		});
	}

	/**
	 * @param amount The amount as it was computed.
	 * @param currency The currency it is expressed in.
	 * @returns The amount at the storage scale of a money column.
	 * @throws BadRequestException when the amount is negative or is not an exact decimal.
	 */
	private normalizeAmount(amount: DecimalString | number, currency: CurrencyCode): DecimalString {
		try {
			const money = Money.of(normalizeDecimal(amount, '0'), currency).round();

			if (money.isNegative()) {
				throw new BadRequestException('SUBSCRIPTION_BILLING_AMOUNT_INVALID: a cycle cannot bill a negative amount.');
			}

			return money.toStorageString();
		} catch (error) {
			if (error instanceof BadRequestException) {
				throw error;
			}

			throw new BadRequestException(`SUBSCRIPTION_BILLING_AMOUNT_INVALID: ${(error as Error).message}`);
		}
	}
}
