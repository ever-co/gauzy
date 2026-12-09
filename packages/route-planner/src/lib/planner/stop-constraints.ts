import { CapacityLoad, EpochSeconds, TimeWindow, TripRoute, TripStop } from '../trip.types';

/** Load and capacity amounts have at most this many decimal places. */
export const LOAD_DECIMAL_PLACES = 6;

/** The largest load or capacity amount: up to it, an amount of 6 decimal places converts to millionths exactly. */
export const MAX_LOAD_AMOUNT = 1_000_000_000;

const MILLIONTHS_PER_UNIT = 10 ** LOAD_DECIMAL_PLACES;

/** A capacity dimension over its limit, and by how much. */
export interface CapacityExcess {
	dimension: string;
	excess: number;
}

/**
 * The earliest time service can start inside one of the windows for an arrival: the arrival itself when a window is
 * open, the opening of a later window otherwise. `null` when every window closes before the arrival. Without windows
 * a stop can be served at any time.
 */
export function earliestServiceStart(
	arrivesAt: EpochSeconds,
	windows: readonly TimeWindow[] | undefined
): EpochSeconds | null {
	if (!windows || windows.length === 0) {
		return arrivesAt;
	}
	let earliest: EpochSeconds | null = null;
	for (const window of windows) {
		const startsAt = Math.max(arrivesAt, window.opensAt);
		const stillOpen = startsAt <= window.closesAt;
		const sooner = earliest === null || startsAt < earliest;
		if (stillOpen && sooner) {
			earliest = startsAt;
		}
	}
	return earliest;
}

/** How long after the last of its windows closed a stop is reached; 0 when it has no window. */
export function secondsLate(arrivesAt: EpochSeconds, windows: readonly TimeWindow[] | undefined): number {
	if (!windows || windows.length === 0) {
		return 0;
	}
	const closings = windows.map((window) => window.closesAt);
	const lastClose = Math.max(...closings);
	const late = arrivesAt - lastClose;
	return Math.max(0, late);
}

/**
 * The amount of a dimension in a load; 0 when the load does not list it. Dimension names are the consumer's, so only
 * the load's own keys count: `constructor` or `toString` would otherwise read what every object inherits.
 */
export function loadAmount(load: CapacityLoad | undefined, dimension: string): number {
	const listed = load !== undefined && Object.hasOwn(load, dimension);
	if (listed) {
		return load[dimension];
	}
	return 0;
}

/**
 * A load per dimension in millionths of a unit, as whole numbers of any size: sums and comparisons are exact, where
 * binary floating point makes 0.1 + 0.2 come out above 0.3.
 */
export type ExactLoad = ReadonlyMap<string, bigint>;

/** The millionths of a load. Its amounts are those `assertLoadAmounts` accepts, which convert exactly. */
export function exactLoadOf(load: CapacityLoad | null | undefined): ExactLoad {
	const exact = new Map<string, bigint>();
	for (const [dimension, amount] of Object.entries(load ?? {})) {
		exact.set(dimension, toMillionths(amount));
	}
	return exact;
}

/** A load in units again, as own keys, so a dimension named `__proto__` stays a number and not the prototype. */
export function loadOfExact(load: ExactLoad): CapacityLoad {
	const amounts = new Map<string, number>();
	for (const [dimension, millionths] of load) {
		amounts.set(dimension, fromMillionths(millionths));
	}
	return Object.fromEntries(amounts);
}

/** The sum of two loads, per dimension. */
export function addExactLoads(current: ExactLoad, added: ExactLoad): ExactLoad {
	const totals = new Map<string, bigint>(current);
	for (const [dimension, millionths] of added) {
		const before = totals.get(dimension) ?? 0n;
		totals.set(dimension, before + millionths);
	}
	return totals;
}

/** Each dimension where a load passes a capacity, by how much; a dimension the capacity does not list has no limit. */
export function exactExcesses(load: ExactLoad, capacity: ExactLoad): CapacityExcess[] {
	const excesses: CapacityExcess[] = [];
	for (const [dimension, limit] of capacity) {
		const carried = load.get(dimension) ?? 0n;
		const excess = carried - limit;
		if (excess > 0n) {
			excesses.push({ dimension, excess: fromMillionths(excess) });
		}
	}
	return excesses;
}

/** The sum of two loads, per dimension, added exactly. */
export function addLoad(current: CapacityLoad, added: CapacityLoad | undefined): CapacityLoad {
	const exactCurrent = exactLoadOf(current);
	const exactAdded = exactLoadOf(added);
	const total = addExactLoads(exactCurrent, exactAdded);
	return loadOfExact(total);
}

/** Each dimension where a load passes a capacity, compared exactly; a dimension the capacity does not list has no limit. */
export function overCapacity(load: CapacityLoad, capacity: CapacityLoad | undefined): CapacityExcess[] {
	const exactLoad = exactLoadOf(load);
	const exactCapacity = exactLoadOf(capacity);
	return exactExcesses(exactLoad, exactCapacity);
}

function toMillionths(amount: number): bigint {
	const scaled = amount * MILLIONTHS_PER_UNIT;
	const rounded = Math.round(scaled);
	return BigInt(rounded);
}

function fromMillionths(millionths: bigint): number {
	return Number(millionths) / MILLIONTHS_PER_UNIT;
}

/** The time spent at a stop. */
export function serviceSecondsOf(stop: TripStop): number {
	return stop.serviceSeconds ?? 0;
}

/**
 * Refuses a window whose times are not whole seconds, or that closes before it opens: it could never be met, and no
 * lateness could be measured from it.
 */
export function assertTimeWindows(stop: TripStop): void {
	const windows = stop.timeWindows ?? [];
	for (const [index, window] of windows.entries()) {
		assertWholeNumber(window.opensAt, `Stop ${stop.id}: timeWindows[${index}].opensAt`);
		assertWholeNumber(window.closesAt, `Stop ${stop.id}: timeWindows[${index}].closesAt`);
		if (window.closesAt < window.opensAt) {
			throw new RangeError(`Stop ${stop.id} has a time window that closes before it opens.`);
		}
	}
}

/** Refuses a service time that is negative or not whole seconds: a route would leave the stop before reaching it. */
export function assertServiceSeconds(stop: TripStop): void {
	// Plans travel as JSON, where an absent value can arrive as null.
	const serviceSeconds: number | null | undefined = stop.serviceSeconds;
	const absent = serviceSeconds === undefined || serviceSeconds === null;
	if (absent) {
		return;
	}
	assertWholeAmount(serviceSeconds, `Stop ${stop.id}: serviceSeconds`);
}

/**
 * Refuses a load or capacity amount that is not a finite number, or that is negative: a NaN amount would never pass a
 * limit, so the limit would stop applying. Neither a delivery trip nor a technician's day picks goods up on the way, so
 * a stop only ever adds to a load. An amount also stays within what millionths hold exactly: at most 6 decimal
 * places, and no more than `MAX_LOAD_AMOUNT`.
 */
export function assertLoadAmounts(load: CapacityLoad | null | undefined, label: string): void {
	for (const [dimension, amount] of Object.entries(load ?? {})) {
		assertLoadAmount(amount, `${label}.${dimension}`);
	}
}

function assertLoadAmount(amount: number, label: string): void {
	if (!Number.isFinite(amount)) {
		throw new RangeError(`${label} must be a finite number (got ${amount}).`);
	}
	if (amount < 0) {
		throw new RangeError(`${label} cannot be negative (got ${amount}).`);
	}
	if (amount > MAX_LOAD_AMOUNT) {
		throw new RangeError(`${label} cannot be more than ${MAX_LOAD_AMOUNT} (got ${amount}).`);
	}
	const millionths = toMillionths(amount);
	const roundTrip = fromMillionths(millionths);
	if (roundTrip !== amount) {
		throw new RangeError(`${label} has more than ${LOAD_DECIMAL_PLACES} decimal places (got ${amount}).`);
	}
}

/** Refuses a departure or a return limit that is not whole seconds. */
export function assertRouteTimes(route: TripRoute): void {
	assertWholeNumber(route.departsAt, `Route ${route.id}: departsAt`);
	const returnBy = route.returnBy;
	const unlimited = returnBy === undefined || returnBy === null;
	if (unlimited) {
		return;
	}
	assertWholeNumber(returnBy, `Route ${route.id}: returnBy`);
}

/** Refuses a value that is not a whole number: times and durations are whole seconds, distances whole meters. */
export function assertWholeNumber(value: number, label: string): void {
	if (Number.isSafeInteger(value)) {
		return;
	}
	throw new RangeError(`${label} must be a whole number (got ${value}).`);
}

/** Refuses an amount, such as a duration or a distance, that is negative or not whole. */
export function assertWholeAmount(value: number, label: string): void {
	assertWholeNumber(value, label);
	if (value < 0) {
		throw new RangeError(`${label} cannot be negative (got ${value}).`);
	}
}
