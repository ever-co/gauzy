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
 * @returns The stored amount and, when it had to be rounded, both values; `undefined` when there is no amount, or
 * what was given is not a number.
 */
export function roundedBudget(amount: unknown): { stored: number; rounded?: IHubstaffRoundedBudget } | undefined {
	// Only a number, or text holding one, is an amount: `Number()` would read blank text, `[]` or `false` as 0
	const given =
		typeof amount === 'number' ? amount : typeof amount === 'string' && amount.trim() ? Number(amount) : NaN;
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
		// Registered before the work starts, and over whichever way it ends: the next call runs the work again.
		// A promise's executor runs at once, so `settle` is set before `work()` is called below.
		let settle!: { resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void };
		const started = new Promise<T>((resolve, reject) => (settle = { resolve, reject }));
		this.running.set(key, started);
		void started.then(
			() => this.running.delete(key),
			() => this.running.delete(key)
		);
		try {
			work().then(settle.resolve, settle.reject);
		} catch (error) {
			settle.reject(error);
		}
		return started;
	}

	/** How many keys are in hand. */
	get size(): number {
		return this.running.size;
	}
}
