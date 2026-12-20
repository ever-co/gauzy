import { NotFoundException } from '@nestjs/common';

/**
 * For the `.catch()` of a lookup: a miss (`NotFoundException`) is `null`, any other error is rethrown. A lookup that
 * failed (a timeout, a lost connection) must stop its step, never read as "not there yet" and lead to a second record.
 *
 * @param error What the lookup threw.
 */
export function absentAsNull(error: unknown): null {
	if (error instanceof NotFoundException) {
		return null;
	}
	throw error;
}

/** A budget as Hubstaff gives it, and as it is stored: a whole number. */
export interface IHubstaffRoundedBudget {
	readonly given: number;
	readonly stored: number;
}

/**
 * A budget amount rounded to the nearest whole unit, as budgets are stored as whole numbers.
 *
 * @param amount The amount Hubstaff gave.
 * @returns The stored amount and, when it had to be rounded, both values; `undefined` when there is no amount.
 */
export function roundedBudget(amount: unknown): { stored: number; rounded?: IHubstaffRoundedBudget } | undefined {
	if (amount === undefined || amount === null || amount === '') {
		return undefined;
	}
	const given = Number(amount);
	if (!Number.isFinite(given)) {
		return undefined;
	}
	const stored = Math.round(given);
	return stored === given ? { stored } : { stored, rounded: { given, stored } };
}

/**
 * Runs one piece of work per key at a time: a caller that asks for a key already in hand waits for that work and gets
 * its answer, so two parts of one run never create the same record twice.
 */
export class HubstaffSingleFlight<T> {
	private readonly running = new Map<string, Promise<T>>();

	/**
	 * @param key What the work is for.
	 * @param work The work, run only when no work for the key is in hand.
	 */
	run(key: string, work: () => Promise<T>): Promise<T> {
		const running = this.running.get(key);
		if (running) {
			return running;
		}
		const started = work().finally(() => this.running.delete(key));
		this.running.set(key, started);
		return started;
	}

	/** How many keys are in hand. */
	get size(): number {
		return this.running.size;
	}
}
