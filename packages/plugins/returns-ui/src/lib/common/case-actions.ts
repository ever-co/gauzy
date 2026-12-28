import { PermissionsEnum } from '@gauzy/contracts';
import {
	IOrderClaim,
	IOrderExchange,
	IOrderReturn,
	OrderReturnStatus,
	ResolutionStatus
} from '../models/returns.model';

/**
 * What may be done with a return, a claim or an exchange: by its state, as the API's own rules have it, and by the
 * permissions of the person. An action somebody may not take is not offered.
 */
interface IActionRule<TStatus> {
	statuses: readonly TStatus[];
	/** Every one of them is needed. */
	permissions: readonly PermissionsEnum[];
}

/** Whether the person holds a permission. */
export type Holds = (permission: PermissionsEnum) => boolean;

export type ReturnAction = 'approve' | 'receive' | 'refund' | 'shipping' | 'close' | 'reject' | 'cancel';
export type ResolutionAction = 'approve' | 'close' | 'reject' | 'cancel';

const { RETURNS_APPROVE, RETURNS_REJECT, RETURNS_RECEIVE, RETURNS_CREATE, REFUNDS_APPROVE } = PermissionsEnum;

const RETURN_RULES: Readonly<Record<ReturnAction, IActionRule<OrderReturnStatus>>> = {
	approve: { statuses: ['OPEN', 'REQUESTED'], permissions: [RETURNS_APPROVE] },
	receive: { statuses: ['APPROVED', 'PARTIALLY_RECEIVED'], permissions: [RETURNS_RECEIVE] },
	// The payments behind a refund ask for their own permission; without it the API refuses every refund.
	refund: {
		statuses: ['PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'],
		permissions: [RETURNS_RECEIVE, REFUNDS_APPROVE]
	},
	shipping: { statuses: ['APPROVED'], permissions: [RETURNS_CREATE] },
	close: { statuses: ['PARTIALLY_RECEIVED', 'RECEIVED'], permissions: [RETURNS_RECEIVE] },
	reject: { statuses: ['OPEN', 'REQUESTED', 'APPROVED'], permissions: [RETURNS_REJECT] },
	cancel: { statuses: ['OPEN', 'REQUESTED', 'APPROVED'], permissions: [RETURNS_CREATE] }
};

function resolutionRules(
	resolve: PermissionsEnum,
	create: PermissionsEnum
): Readonly<Record<ResolutionAction, IActionRule<ResolutionStatus>>> {
	return {
		approve: { statuses: ['OPEN', 'REQUESTED'], permissions: [resolve] },
		close: { statuses: ['APPROVED'], permissions: [resolve] },
		reject: { statuses: ['OPEN', 'REQUESTED', 'APPROVED'], permissions: [resolve] },
		cancel: { statuses: ['OPEN', 'REQUESTED', 'APPROVED'], permissions: [create] }
	};
}

const CLAIM_RULES = resolutionRules(PermissionsEnum.CLAIMS_RESOLVE, PermissionsEnum.CLAIMS_CREATE);
const EXCHANGE_RULES = resolutionRules(PermissionsEnum.EXCHANGES_RESOLVE, PermissionsEnum.EXCHANGES_CREATE);

function allowed<TAction extends string, TStatus>(
	rules: Readonly<Record<TAction, IActionRule<TStatus>>>,
	status: TStatus,
	holds: Holds
): TAction[] {
	return (Object.keys(rules) as TAction[]).filter(
		(action) => rules[action].statuses.includes(status) && rules[action].permissions.every(holds)
	);
}

export function returnActions(record: Pick<IOrderReturn, 'status'>, holds: Holds): ReturnAction[] {
	return allowed(RETURN_RULES, record.status, holds);
}

/**
 * A claim for money back whose refund was started and never confirmed: the API marks it and keeps it approved, and
 * approving it again finishes the same refund instead of paying a second one.
 */
export function hasUnfinishedRefund(claim: Pick<IOrderClaim, 'type' | 'status' | 'metadata'>): boolean {
	return (
		claim.type === 'REFUND' &&
		claim.status === 'APPROVED' &&
		typeof claim.metadata?.['refundDecisionKey'] === 'string'
	);
}

export function claimActions(
	claim: Pick<IOrderClaim, 'type' | 'status' | 'metadata'>,
	holds: Holds
): ResolutionAction[] {
	const actions = allowed(CLAIM_RULES, claim.status, holds);
	if (hasUnfinishedRefund(claim) && holds(PermissionsEnum.CLAIMS_RESOLVE)) actions.unshift('approve');
	// Approving a claim for money back gives the money back.
	const mayRefund = claim.type !== 'REFUND' || holds(REFUNDS_APPROVE);
	return mayRefund ? actions : actions.filter((action) => action !== 'approve');
}

export function exchangeActions(exchange: Pick<IOrderExchange, 'status'>, holds: Holds): ResolutionAction[] {
	return allowed(EXCHANGE_RULES, exchange.status, holds);
}

/** Why the API would refuse to approve the exchange as it stands, or nothing. */
export function exchangeBlockerKey(exchange: IOrderExchange): string | null {
	if (!exchange.lines?.length) return 'RETURNS.EXCHANGES.NEEDS_ITEMS';
	return exchange.returnId ? null : 'RETURNS.EXCHANGES.NEEDS_RETURN';
}
