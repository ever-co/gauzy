import { ID, OperationStatus } from '@gauzy/contracts';
import { IRunOperation, IRunResult } from '../models/subscription.model';

const LIVE_STATUSES: readonly OperationStatus[] = [
	OperationStatus.PENDING,
	OperationStatus.RUNNING,
	OperationStatus.COMPENSATING
];

/** Whether a run still has something to do, so that its numbers change. */
export function isRunLive(run: Pick<IRunOperation, 'status'>): boolean {
	return LIVE_STATUSES.includes(run.status);
}

/** What a finished run came to; nothing while it runs, or when it stopped before its end. */
export function runResultOf(run: Pick<IRunOperation, 'result'>): IRunResult | null {
	const result = run.result as { output?: IRunResult } | null | undefined;
	return typeof result?.output?.examined === 'number' ? result.output : null;
}

/** What a run notes of each subscription it came to; one that could not be chosen has an outcome too. */
interface IOutcomeOf {
	subscriptionId: ID;
}

/** How many of the subscriptions a run took it has billed so far; nothing until it chose them. */
export function runProgressOf(run: Pick<IRunOperation, 'state' | 'steps'>): { done: number; total: number } | null {
	const step = (name: string) => run.steps?.find((one) => one.name === name);
	const chosen = step('select')?.output as { subscriptionIds?: ID[] } | null | undefined;
	if (!Array.isArray(chosen?.subscriptionIds)) return null;
	const taken = new Set(chosen.subscriptionIds);
	// The outcomes are kept on the run while it bills, and move to the step once it is through. A run may stop before
	// its deadline, so a step that is through has not always billed them all.
	const underWay = run.state?.variables as { billingOutcomes?: IOutcomeOf[] } | null | undefined;
	const through = step('bill')?.output as { outcomes?: IOutcomeOf[] } | null | undefined;
	const outcomes = through?.outcomes ?? underWay?.billingOutcomes ?? [];
	return { done: outcomes.filter(({ subscriptionId }) => taken.has(subscriptionId)).length, total: taken.size };
}

/** Why a run stopped, in the API's own words. The operation keeps its error as the text of an object. */
export function runErrorOf(run: Pick<IRunOperation, 'lastError'>): string | null {
	if (!run.lastError) return null;
	try {
		const { message } = JSON.parse(run.lastError) as { message?: unknown };
		return typeof message === 'string' ? message : run.lastError;
	} catch {
		return run.lastError;
	}
}
