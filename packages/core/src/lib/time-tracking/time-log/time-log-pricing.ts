import { IEmployee, IReportDayTaskRow, ITimeLog, ITimeLogStoredRates, OwedRateSource } from '@gauzy/contracts';
import { addDecimalStrings } from '../../money/decimal';
import { isPayRateSet, StoredPayRate } from '../../employee/pay-rate';
import { owedRateOf } from './owed-rate';
import { DefaultBillRate } from './default-bill-rate';
import { calculateBillableAmount } from './time-log.utils';

type Rate = number | string | null | undefined;

/** A log as the pricing reads it: the rates it stores, and its employee for a log that stores none. */
export type PricedLog = Pick<ITimeLog, 'billRateValue' | 'billRateCurrency' | 'ratesStored'> & {
	employeeId?: ITimeLog['employeeId'];
	employee?: (Pick<IEmployee, 'billRateValue' | 'billRateCurrency'> & Partial<Pick<IEmployee, 'id'>>) | null;
};

/** A rate and the currency it is in (already the organization's when the rate states none). */
export interface PricedRate {
	rate: Rate;
	currency: string | null;
}

/** An amount, and the currency it is in. */
export interface CurrencyAmount {
	currency: string | null;
	amount: number;
}

/** What a log's time is owed at, and which of the member's rates that is. */
export interface OwedLogRate extends PricedRate {
	rateSource: OwedRateSource;
}

/** What a member is owed for some time, in one currency. */
export interface OwedLine {
	amount: number;
	duration: number;
	rateSource: OwedRateSource;
	currency: string | null;
}

/** Whether a time log stores the rates that price it (a boolean column some drivers return as 0 or 1). */
export function storesRates(log: Pick<ITimeLog, 'ratesStored'> | null | undefined): boolean {
	const marker: unknown = log?.ratesStored;
	return marker === true || marker === 1 || marker === '1' || marker === 'true';
}

/** Whether a rate prices time: only a positive one does. A member nobody set a rate for is stored with 0. */
function isPositiveRate(rate: Rate): boolean {
	return Number(rate) > 0;
}

/**
 * The billing rate that prices a log's time: the one it stores, else, for a log recorded around the API, the
 * member's current rate, as all time was priced before rates were stored. The currency is the rate's own; empty,
 * it is the organization's.
 *
 * Where that rate is not positive (the member had no rate of their own) and the organization sets a default billing
 * rate, the default prices the time, in the default's currency, as it prices a member without a rate on the live
 * rates (`billRateOf`). The default is read when the report is read, never stored in the log: a log stores the
 * member's own rates only.
 *
 * @param log The log, with its employee when it may store no rate.
 * @param defaultRate The organization's default billing rate, or null when it sets none or the caller does not price
 * at it.
 */
export function billingRateOfLog(log: PricedLog, defaultRate: DefaultBillRate | null = null): PricedRate {
	let own: PricedRate = { rate: log.employee?.billRateValue, currency: log.employee?.billRateCurrency ?? null };
	if (storesRates(log)) {
		own = { rate: log.billRateValue, currency: log.billRateCurrency ?? null };
	}
	const pricesAtDefault = !!defaultRate && !isPositiveRate(own.rate);
	if (pricesAtDefault) {
		return { rate: defaultRate.value, currency: defaultRate.currency };
	}
	return own;
}

/**
 * The billing rate that prices a log's time (see {@link billingRateOfLog}), its currency the organization's when
 * the rate states none.
 */
export function billedRateOf(
	log: PricedLog,
	organizationCurrency: string | null,
	defaultRate: DefaultBillRate | null = null
): PricedRate {
	const { rate, currency } = billingRateOfLog(log, defaultRate);
	return { rate, currency: currency || organizationCurrency };
}

/**
 * What a log's time costs against a project or client budget: its hours at the billing rate that prices it (the
 * organization's default for a member without a rate, when it sets one), in floating point as the budgets always
 * added it; nothing without a rate.
 */
export function budgetCostOf(
	log: PricedLog & { duration?: number },
	defaultRate: DefaultBillRate | null = null
): number {
	const { rate } = billingRateOfLog(log, defaultRate);
	const hourlyRate = Number(rate) || 0;
	return ((Number(log.duration) || 0) / 3600) * hourlyRate;
}

/**
 * Whether a budget report needs the organization's default billing rate: a cost budget whose time includes a log
 * that the rate it stores (or, storing none, its member's) does not price. Hour budgets count hours and price nothing.
 *
 * @param targets The budget targets (projects or clients), each with its budget type and its time logs.
 * @param hoursType The budget type that counts hours.
 */
export function budgetLogsNeedDefaultRate(
	targets: ReadonlyArray<{ budgetType?: string; timeLogs?: ReadonlyArray<PricedLog> }>,
	hoursType: string
): boolean {
	return targets.some((target) => {
		const isCostBudget = target.budgetType !== hoursType;
		const logs = target.timeLogs ?? [];
		return isCostBudget && logs.some((log) => !isPositiveRate(billingRateOfLog(log).rate));
	});
}

/** A rate as a report states it: a number, or null for none. */
function rateOrNull(rate: Rate): number | null {
	const isMissing = rate === null || rate === undefined || rate === '';
	if (isMissing) {
		return null;
	}
	return Number(rate);
}

/**
 * The billing rate a report row of the log states, so a client prices the row as the API does.
 *
 * A log that stores no rate is priced at its employee's current billing rate, one of the employee's money fields: the
 * row states it only when `mayReadEmployeeMoney` lets the caller read that employee's money (their own, or every
 * employee's, see `mayReadMoneyOf`), and leaves it out otherwise, as the employee's own record does. A rate the log
 * stores is the log's own and is always stated.
 *
 * @param log The log, with its employee when it may store no rate.
 * @param mayReadEmployeeMoney Whether the caller may read the money fields of the log's employee.
 */
export function rateOfReportRow(
	log: PricedLog,
	mayReadEmployeeMoney: (log: PricedLog) => boolean
): Partial<Pick<IReportDayTaskRow, 'billRateValue' | 'billRateCurrency'>> {
	if (!storesRates(log) && !mayReadEmployeeMoney(log)) {
		return {};
	}
	const { rate, currency } = billingRateOfLog(log);
	return { billRateValue: rateOrNull(rate), billRateCurrency: currency };
}

/**
 * The client rates a report row of the log states, on a report that asks for them (`withClientRates`), with whether
 * the log keeps its rates; nothing otherwise, so a report that does not ask answers as before.
 */
export function clientRatesOfReportRow(
	log: Pick<ITimeLog, 'ratesStored' | 'clientRates'>
): Pick<IReportDayTaskRow, 'ratesStored' | 'clientRates'> {
	if (!log.clientRates) {
		return {};
	}
	return { ratesStored: storesRates(log), clientRates: log.clientRates };
}

/** The key two shares of time are priced together under: the same rate in the same currency. */
function shareKeyOf({ rate, currency }: PricedRate): string {
	const value = rateOrNull(rate);
	return `${value ?? 'none'}|${currency ?? ''}`;
}

/**
 * What some time costs when each log is priced at its own rate. The logs are summed per rate and currency and each
 * sum is priced once, as one rate priced a whole week before rates were stored, so a period at one rate reads the
 * same amount to the cent; the amounts of a currency are then added exactly. Currencies are never added together,
 * and time without a rate adds nothing.
 *
 * @param logs The logs, each with its duration in seconds.
 * @param rateOf The rate of a log, its currency already the organization's when the rate states none.
 * @returns One amount per currency, in the order the currencies first appear; none when nothing has a rate.
 */
export function amountsOf<T extends { duration?: number }>(
	logs: T[],
	rateOf: (log: T) => PricedRate
): CurrencyAmount[] {
	const shares = new Map<string, PricedRate & { duration: number }>();
	for (const log of logs) {
		const priced = rateOf(log);
		const key = shareKeyOf(priced);
		const share = shares.get(key) ?? { ...priced, duration: 0 };
		share.duration += Number(log.duration) || 0;
		shares.set(key, share);
	}
	const byCurrency = new Map<string, CurrencyAmount>();
	for (const share of shares.values()) {
		const amount = calculateBillableAmount(share.duration, share.rate, share.currency);
		if (amount === null) {
			continue;
		}
		const key = share.currency ?? '';
		const total = byCurrency.get(key) ?? { currency: share.currency, amount: 0 };
		total.amount = Number(addDecimalStrings(total.amount, amount));
		byCurrency.set(key, total);
	}
	return [...byCurrency.values()];
}

/**
 * The amounts of some lines added per currency, exactly: the total of one currency is never added to another's.
 *
 * @param lines The lines, each with its amount and the currency it is in.
 * @returns One total per currency, in the order the currencies first appear.
 */
export function totalsByCurrencyOf(
	lines: ReadonlyArray<{ amount: number; currency?: string | null }>
): CurrencyAmount[] {
	const byCurrency = new Map<string, CurrencyAmount>();
	for (const line of lines) {
		const currency = line.currency ?? null;
		const key = currency ?? '';
		const total = byCurrency.get(key) ?? { currency, amount: 0 };
		total.amount = Number(addDecimalStrings(total.amount, line.amount));
		byCurrency.set(key, total);
	}
	return [...byCurrency.values()];
}

/**
 * What a log's time is owed at. A log that stores its rates is owed at the pay rate it stores, else at the billing
 * rate it stores; a log recorded around the API is owed at the member's current rates, as before (`owedRateOf`).
 *
 * @param log The log, with its employee.
 * @param storedPayRate The pay rate the log stores, given only when the caller may read the member's pay rate.
 * @param livePayRate The member's current pay rate, given only when the caller may read it.
 * @param organizationCurrency The currency of a rate that states none.
 */
export function owedRateOfLog(
	log: PricedLog & { employee?: IEmployee | null },
	storedPayRate: Pick<ITimeLogStoredRates, 'payRateValue' | 'payRateCurrency'> | undefined,
	livePayRate: StoredPayRate | undefined,
	organizationCurrency: string | null
): OwedLogRate {
	if (!storesRates(log)) {
		return owedRateOf(log.employee, livePayRate, organizationCurrency);
	}
	const paysAtPayRate = isPayRateSet(storedPayRate?.payRateValue);
	if (paysAtPayRate) {
		const payCurrency = storedPayRate.payRateCurrency || organizationCurrency;
		return { rate: storedPayRate.payRateValue, currency: payCurrency ?? null, rateSource: 'pay' };
	}
	const billingCurrency = log.billRateCurrency || organizationCurrency;
	return { rate: log.billRateValue, currency: billingCurrency ?? null, rateSource: 'billing' };
}

/**
 * What a member is owed for some time, one line per currency the rates are in: one line in every case where a single
 * rate prices the time, as before rates were stored. A line says the billing rate priced it as soon as part of its
 * time is not priced at the pay rate. Time without a rate is owed nothing, which is still a number.
 *
 * @param logs The logs, each with its duration in seconds.
 * @param rateOf What a log's time is owed at.
 */
export function owedLinesOf<T extends { duration?: number }>(logs: T[], rateOf: (log: T) => OwedLogRate): OwedLine[] {
	const groups = new Map<string, { currency: string | null; logs: T[]; allAtPayRate: boolean }>();
	for (const log of logs) {
		const owed = rateOf(log);
		const key = owed.currency ?? '';
		const group = groups.get(key) ?? { currency: owed.currency, logs: [], allAtPayRate: true };
		group.logs.push(log);
		group.allAtPayRate = group.allAtPayRate && owed.rateSource === 'pay';
		groups.set(key, group);
	}
	const lines: OwedLine[] = [];
	for (const group of groups.values()) {
		const [priced] = amountsOf(group.logs, rateOf);
		const duration = group.logs.reduce((total, log) => total + (Number(log.duration) || 0), 0);
		let rateSource: OwedRateSource = 'billing';
		if (group.allAtPayRate) {
			rateSource = 'pay';
		}
		lines.push({ amount: priced?.amount ?? 0, duration, rateSource, currency: group.currency });
	}
	return lines;
}
