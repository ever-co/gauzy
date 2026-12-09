import { ID } from './base-entity.model';
import { CurrencyCode } from './money.model';

/**
 * The platform's one store of usage counters: figures such as AI tokens and cost, agent writes or the first use of a
 * feature, added up per tenant, organization, subject, metric and calendar window. Core binds it under `USAGE_METER`;
 * a plugin that counts injects it with `@Optional() @Inject(USAGE_METER)`.
 */
export const USAGE_METER = 'USAGE_METER';

/** Who or what a counter counts for. */
export enum UsageSubjectKindEnum {
	TENANT = 'TENANT',
	ORGANIZATION = 'ORGANIZATION',
	USER = 'USER',
	AGENT = 'AGENT',
	CREDENTIAL = 'CREDENTIAL',
	PURPOSE = 'PURPOSE'
}

/** The calendar window a counter adds up over, in UTC. A week starts on Monday. */
export enum UsageGrainEnum {
	DAY = 'DAY',
	WEEK = 'WEEK',
	MONTH = 'MONTH'
}

/** The units that are not a currency. */
export enum UsageUnitEnum {
	COUNT = 'COUNT',
	TOKENS = 'TOKENS'
}

/** What a value is measured in: a count, tokens, or the ISO 4217 code of the currency a cost is in. */
export type UsageUnit = UsageUnitEnum | CurrencyCode;

/**
 * The name of a counted figure: 1 to 96 characters of lower-case `a-z`, `0-9`, `.`, `_`, `:` and `-`, so it is spelled
 * one way on every database. The metric names of the installation's usage report for adoption, `ai.tokens` and
 * `ai.cost` for AI usage, `access.writes` for agent principals.
 */
export type UsageMetric = string;

/** One figure to add to the meter. Every add counts in the day, the week and the month of `at`. */
export interface IUsageMeterAddInput {
	/** The tenant counted for. Defaults to the tenant of the current request. */
	tenantId?: ID;
	/** The organization counted for. Left out or null: a counter of the whole tenant. */
	organizationId?: ID | null;
	subjectKind: UsageSubjectKindEnum;
	/**
	 * The subject: the id of a user, an agent or a credential (a UUID, kept in lower case), or a key spelled like a
	 * metric (a purpose). Left out or null: the counter has no subject.
	 */
	subjectId?: string | null;
	metric: UsageMetric;
	unit: UsageUnit;
	/**
	 * The amount added: a finite number with at most 9 decimal places and 19 digits before the point, which the counter
	 * holds exactly. Anything finer is refused rather than rounded away, so round a computed amount to 9 places first.
	 */
	value: number;
	/** When the usage happened. Defaults to now. */
	at?: Date;
}

/** How an add is written. */
export interface IUsageMeterAddOptions {
	/**
	 * The entity manager of the caller's transaction, TypeORM's or MikroORM's (the configured ORM's). The counters are
	 * then written in that transaction and committed or rolled back with it.
	 *
	 * Concurrent adds of counters that share a window can deadlock on MySQL. Without a manager, the meter runs a
	 * deadlocked add again, up to five times in all. With one, it throws the deadlock at once: on MySQL the deadlock
	 * has then rolled back the caller's whole transaction, not the add alone (PostgreSQL aborts it), so the caller
	 * retries its transaction.
	 */
	manager?: unknown;
}

/**
 * Which counters to read: one subject kind, metric and grain, over the windows from `from` to `to`.
 *
 * The meter checks no permission: it reads the tenant it is given and, with `organizationId` left out, the counters
 * of every organization of that tenant. Callers enforce organization scoping: someone who is not an administrator
 * reads only the organization of their token.
 */
export interface IUsageMeterReadInput {
	/** The tenant read. Defaults to the tenant of the current request. */
	tenantId?: ID;
	/** An organization's counters; null for the counters of the whole tenant; left out for both. */
	organizationId?: ID | null;
	subjectKind: UsageSubjectKindEnum;
	/** One subject's counters; null for the counters without a subject; left out for every subject. */
	subjectId?: string | null;
	metric: UsageMetric;
	/** Left out: every unit the metric was counted in. */
	unit?: UsageUnit;
	grain: UsageGrainEnum;
	/** The window that holds this moment is the first one read. */
	from: Date;
	/** The window that holds this moment is the last one read. Defaults to `from`: one window. */
	to?: Date;
}

/** One counter: the sum of what was added for its subject, metric and unit in one window. */
export interface IUsageCounter {
	tenantId?: ID;
	/** Null for a counter of the whole tenant. */
	organizationId?: ID | null;
	subjectKind: UsageSubjectKindEnum;
	/** Null for a counter without a subject. */
	subjectId?: string | null;
	metric: UsageMetric;
	unit: UsageUnit;
	grain: UsageGrainEnum;
	/** The first day of the window, `YYYY-MM-DD`. */
	windowStart: string;
	value: number;
	/** When the first figure of the window happened, to the second. */
	firstAt: Date;
	/** When the last figure of the window happened, to the second. */
	lastAt: Date;
}

/** The usage meter: adds figures and reads the counters they make. */
export interface IUsageMeter {
	/** Adds one figure to the day, week and month counters of its subject and metric. */
	add(input: IUsageMeterAddInput, options?: IUsageMeterAddOptions): Promise<void>;
	/** The counters that match, ordered by window, organization and subject. */
	read(input: IUsageMeterReadInput): Promise<IUsageCounter[]>;
}
