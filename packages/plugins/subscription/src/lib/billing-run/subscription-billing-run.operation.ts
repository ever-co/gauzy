import { ID } from '@gauzy/contracts';
import { IOperationDefinition, IOperationStepContext } from '@gauzy/core';
import {
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunLine,
	ISubscriptionBillingRunResult
} from '../subscription.types';

/**
 * How long the process driving a run holds it: a run bills one subscription after another, each through the order
 * path, so one step can outlast the platform's default lease of a minute.
 */
export const SUBSCRIPTION_BILLING_RUN_LEASE_MS = 60 * 60 * 1000;

/**
 * How long a run may take. The runtime fixes the deadline when the run opens and refuses any step that would start
 * after it, so a bill step that ended past it would leave customers charged and the report refused, which no retry
 * mends. A run is as long as its `limit`, which nothing caps, so no deadline fits every run: this one is a day, far
 * beyond what a run of a few hundred subscriptions takes, and the bill step stops taking subscriptions a lease before
 * it, so the report it hands over always starts in time.
 */
export const SUBSCRIPTION_BILLING_RUN_DEADLINE_MS = 24 * 60 * 60 * 1000;

/** The steps of a run, in the order they run. */
export enum SubscriptionBillingRunStep {
	SELECT = 'select',
	BILL = 'bill',
	REPORT = 'report'
}

/** What a run was asked, as its operation records it. */
export interface ISubscriptionBillingRunInput {
	/** The instant it bills at, as an ISO string. */
	asOf: string;
	limit?: number;
	/** The subscriptions it was named, when it was named any. */
	subscriptionIds?: ID[];
	planId?: ID;
	customerId?: ID;
	/**
	 * The tenant and the organization the run was opened in, the only scope its steps run in. A run opened before they
	 * were recorded has neither, and its steps refuse it.
	 */
	tenantId?: ID;
	organizationId?: ID;
}

/** What the select step chose. */
export interface ISubscriptionBillingRunSelection {
	/** The subscriptions the bill step bills, in that order. */
	subscriptionIds: ID[];
	/** Same order as subscriptionIds. A resume must never infer a new period from the live calendar. */
	periodStarts: string[];
	/** A plan lookup that failed during selection is counted once, outside the retry cursor. */
	selectionFailures?: ISubscriptionBillingOutcome[];
	/** The due subscriptions whose calendar waits on an open invoice. */
	held: ISubscriptionBillingRunLine[];
	/** The subscriptions the run refused, with the reason. */
	refusals: ISubscriptionBillingRunLine[];
}

/** What the bill step did, per subscription. */
export interface ISubscriptionBillingRunBilled {
	outcomes: ISubscriptionBillingOutcome[];
}

/** What a step reads: the run's request and the outputs of the steps before it. */
export interface ISubscriptionBillingRunStepInput extends ISubscriptionBillingRunInput {
	outputs: {
		select?: ISubscriptionBillingRunSelection;
		bill?: ISubscriptionBillingRunBilled;
	};
}

/** The work of each step. */
export interface ISubscriptionBillingRunSteps {
	select(input: ISubscriptionBillingRunStepInput): Promise<ISubscriptionBillingRunSelection>;
	bill(input: ISubscriptionBillingRunStepInput, context: IOperationStepContext): Promise<ISubscriptionBillingRunBilled>;
	report(input: ISubscriptionBillingRunStepInput, context: IOperationStepContext): Promise<ISubscriptionBillingRunResult>;
}

/**
 * The definition a `SUBSCRIPTION_BILLING_RUN` operation runs: select the subscriptions, bill each one, report what the
 * run did. The last step's output is the operation's result.
 *
 * No step declares a retry or an undo. A step runs once: a run that stops is run again, and billing a cycle twice is
 * refused by the cycle's own idempotency, so nothing a stopped run billed is billed again. What a run bills is never
 * undone by the run: a refund is its own action.
 *
 * @param steps The work of each step.
 * @returns The definition.
 */
export function subscriptionBillingRunDefinition(steps: ISubscriptionBillingRunSteps): IOperationDefinition {
	return {
		defaultDeadlineMs: SUBSCRIPTION_BILLING_RUN_DEADLINE_MS,
		steps: [
			{
				name: SubscriptionBillingRunStep.SELECT,
				order: 1,
				invoke: async (input: ISubscriptionBillingRunStepInput) => ({ output: await steps.select(input) })
			},
			{
				name: SubscriptionBillingRunStep.BILL,
				order: 2,
				invoke: async (input: ISubscriptionBillingRunStepInput, context: IOperationStepContext) => ({
					output: await steps.bill(input, context)
				})
			},
			{
				name: SubscriptionBillingRunStep.REPORT,
				order: 3,
				invoke: async (input: ISubscriptionBillingRunStepInput, context: IOperationStepContext) => ({
					output: await steps.report(input, context)
				})
			}
		]
	};
}
