import { BadRequestException, Injectable } from '@nestjs/common';
import { randomInt, randomUUID } from 'crypto';
import { EntityManager as TypeOrmEntityManager } from 'typeorm';
import { EntityManager as MikroOrmEntityManager } from '@mikro-orm/knex';
import { isMySQL, isPostgres } from '@gauzy/config';
import {
	ID,
	IUsageCounter,
	IUsageMeter,
	IUsageMeterAddInput,
	IUsageMeterAddOptions,
	IUsageMeterReadInput,
	UsageGrainEnum,
	UsageMetric,
	UsageSubjectKindEnum,
	UsageUnit
} from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { getORMType, MultiORM, MultiORMEnum } from '../core/utils';
import { prepareSQLQuery, toPositionalStatement } from '../database/database.helper';
import { MikroOrmUsageCounterRepository } from './repository/mikro-orm-usage-counter.repository';
import { TypeOrmUsageCounterRepository } from './repository/type-orm-usage-counter.repository';

/** The key value that stands for "no organization" or "no subject" in the unique key of a counter. */
const EMPTY_KEY = '*';

/** The longest metric name and subject id the table holds. */
const METRIC_MAX_LENGTH = 96;
const SUBJECT_ID_MAX_LENGTH = 96;

/** `COUNT`, `TOKENS` or a currency code: upper-case letters, at most eight, so one unit is always spelled one way. */
const UNIT_PATTERN = /^[A-Z]{1,8}$/;

/**
 * What `numeric(28,9)` holds exactly: nine decimal places, and nineteen digits before the point. The column rounds
 * anything finer, so ten additions of `0.0000000004` would leave a counter at zero.
 */
const VALUE_MAX_DECIMAL_PLACES = 9;
const VALUE_LIMIT = 1e19;

/** A metric name, or a subject id that is not a UUID: lower-case ASCII letters, digits and `.`, `_`, `:`, `-`. */
const NAME_PATTERN = /^[a-z0-9._:-]+$/;

/** A UUID in either case; the meter writes and compares it in lower case. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a counter's key is made of, in the add and the read alike. */
type ICounterIdentity = Pick<IUsageMeterAddInput, 'tenantId' | 'organizationId' | 'subjectId'>;

const SUBJECT_KINDS: readonly string[] = Object.values(UsageSubjectKindEnum);
const GRAINS: readonly UsageGrainEnum[] = Object.values(UsageGrainEnum);

/** The columns an add writes, in the order of its `VALUES`. */
const INSERT_COLUMNS =
	'"id", "tenantId", "organizationId", "organizationKey", "subjectKind", "subjectId", "subjectKey", "metric", "unit", "grain", "windowStart", "value", "firstAt", "lastAt"';

/** The unique key of a counter: one row per tenant, organization, subject, metric, unit, grain and window. */
const COUNTER_KEY =
	'"tenantId", "organizationKey", "subjectKind", "subjectKey", "metric", "unit", "grain", "windowStart"';

/** How each dialect adds to the row of a counter that already exists, in the statement that inserts it. */
const POSTGRES_INCREMENT = ` ON CONFLICT (${COUNTER_KEY}) DO UPDATE SET "value" = "usage_counter"."value" + EXCLUDED."value", "firstAt" = LEAST("usage_counter"."firstAt", EXCLUDED."firstAt"), "lastAt" = GREATEST("usage_counter"."lastAt", EXCLUDED."lastAt"), "updatedAt" = now()`;
const MYSQL_INCREMENT = ` ON DUPLICATE KEY UPDATE "value" = "value" + VALUES("value"), "firstAt" = LEAST("firstAt", VALUES("firstAt")), "lastAt" = GREATEST("lastAt", VALUES("lastAt")), "updatedAt" = CURRENT_TIMESTAMP(6)`;
const SQLITE_INCREMENT = ` ON CONFLICT (${COUNTER_KEY}) DO UPDATE SET "value" = "usage_counter"."value" + excluded."value", "firstAt" = MIN("usage_counter"."firstAt", excluded."firstAt"), "lastAt" = MAX("usage_counter"."lastAt", excluded."lastAt"), "updatedAt" = datetime('now')`;

/** How many times an add runs its statement when the database ends it in a deadlock, the first run included. */
const DEADLOCK_ATTEMPTS = 5;

/** The pause before an add runs a deadlocked statement again: a random 5 to 50 ms, times the runs that deadlocked. */
const DEADLOCK_PAUSE_MIN_MS = 5;
const DEADLOCK_PAUSE_MAX_MS = 50;

/** How the database says it ended a statement in a deadlock: MySQL's errno or code, or PostgreSQL's SQLSTATE. */
const MYSQL_DEADLOCK_ERRNO = 1213;
const DEADLOCK_CODES: readonly string[] = ['ER_LOCK_DEADLOCK', '40P01'];

/**
 * The columns a read answers. The dates and timestamps are read as text on every dialect, so no driver turns them
 * into a local-time `Date`.
 */
const READ_COLUMNS =
	'"tenantId", "organizationId", "subjectKind", "subjectId", "metric", "unit", "grain", CAST("windowStart" AS CHAR(10)) AS "windowStart", "value", CAST("firstAt" AS CHAR(19)) AS "firstAt", CAST("lastAt" AS CHAR(19)) AS "lastAt"';

/** A statement written with `:name` parameters, and their values. */
interface INamedStatement {
	sql: string;
	parameters: Record<string, unknown>;
}

/** Runs a statement on one connection: TypeORM's or MikroORM's, a transaction's or the pool's. */
type RunStatement = (statement: INamedStatement, method: 'all' | 'run') => Promise<unknown>;

/** The error a failed statement throws, as far as the meter reads it: TypeORM's, its driver's, or MikroORM's. */
interface IStatementFailure {
	code?: unknown;
	errno?: unknown;
	driverError?: IStatementFailure;
}

/** A counter row, as a read answers it. */
interface IUsageCounterRow {
	tenantId: ID;
	organizationId: ID | null;
	subjectKind: UsageSubjectKindEnum;
	subjectId: string | null;
	metric: UsageMetric;
	unit: UsageUnit;
	grain: UsageGrainEnum;
	windowStart: string;
	value: string | number;
	firstAt: string;
	lastAt: string;
}

/**
 * The usage meter: the platform's one store of usage counters, bound to `USAGE_METER`.
 *
 * Every add counts in three counters, the day, the ISO week and the month (UTC) of the usage, with one statement that
 * inserts each counter or adds to the one there. Two processes adding to one counter at the same time therefore end
 * in one row holding both figures, on every dialect; no add reads a counter before writing it.
 *
 * Concurrent adds of counters that share a window can still deadlock on MySQL, whose upsert takes next-key locks.
 * InnoDB then rolls back the whole statement of one of them, so an add that writes outside any transaction runs it
 * again, up to five times in all; an add in a transaction throws the deadlock to its caller, whose whole transaction
 * the deadlock has rolled back (MySQL) or aborted (PostgreSQL).
 *
 * Every column of a counter's key has one spelling: ids in lower case, metric names and subject ids that are not
 * UUIDs in lower-case ASCII, units in upper case. MySQL's default collation ignores case and accents where PostgreSQL
 * and SQLite compare bytes, so a key two spellings could reach would be one counter on MySQL and two elsewhere; the
 * meter refuses every spelling but the one, so all three databases find the same row.
 *
 * Statements are written in SQL rather than through either ORM's repository, so the same statement runs on the
 * configured ORM, or in the transaction the caller hands over, whichever ORM it belongs to.
 */
@Injectable()
export class UsageMeterService implements IUsageMeter {
	private readonly ormType: MultiORM = getORMType();

	constructor(
		private readonly typeOrmUsageCounterRepository: TypeOrmUsageCounterRepository,
		private readonly mikroOrmUsageCounterRepository: MikroOrmUsageCounterRepository
	) {}

	/**
	 * Adds one figure to the day, week and month counters of its tenant, organization, subject, metric and unit.
	 *
	 * @param input The figure, and who and what it counts for.
	 * @param options `manager`: the entity manager of the caller's transaction, to write the counters in it.
	 * @throws BadRequestException when the input cannot be counted, or names no tenant outside a request.
	 * @throws The database's error, unchanged, when the statement fails: at once in a transaction, otherwise when it
	 * fails other than in a deadlock or deadlocks five times.
	 */
	async add(input: IUsageMeterAddInput, options: IUsageMeterAddOptions = {}): Promise<void> {
		assertCountable(input);
		const at = input.at ?? new Date();
		assertValidDate(at, 'at');
		const tenantId = resolveTenant(input.tenantId);
		const counter = inCanonicalSpelling(input, tenantId);
		const statement = incrementStatement(counter, tenantId, at);
		const run = this.statementRunner(options.manager);
		const runOnce = () => run(statement, 'run');
		if (this.writesInTransaction(options.manager)) {
			// A deadlock rolls back the whole transaction, not this statement alone: only its caller can run it again.
			await runOnce();
			return;
		}
		await runAgainOnDeadlock(runOnce);
	}

	/**
	 * Reads the counters of one subject kind, metric and grain over the windows from `from` to `to`.
	 *
	 * @param input What to read.
	 * @returns The counters, ordered by window, organization, subject and unit.
	 * @throws BadRequestException when the input is not a valid read, or names no tenant outside a request.
	 */
	async read(input: IUsageMeterReadInput): Promise<IUsageCounter[]> {
		assertReadable(input);
		const tenantId = resolveTenant(input.tenantId);
		const query = inCanonicalSpelling(input, tenantId);
		const statement = readStatement(query, tenantId);
		const run = this.statementRunner();
		const rows = (await run(statement, 'all')) as IUsageCounterRow[];
		return rows.map(toUsageCounter);
	}

	/** The runner of the caller's transaction when one is handed over, else the configured ORM's. */
	private statementRunner(manager?: unknown): RunStatement {
		if (manager instanceof TypeOrmEntityManager) {
			return typeOrmStatementRunner(manager);
		}
		if (manager instanceof MikroOrmEntityManager) {
			return mikroOrmStatementRunner(manager);
		}
		const isHandedOver = manager !== undefined && manager !== null;
		if (isHandedOver) {
			throw new BadRequestException('The usage meter writes only through a TypeORM or MikroORM entity manager.');
		}
		if (this.ormType === MultiORMEnum.MikroORM) {
			return mikroOrmStatementRunner(this.mikroOrmUsageCounterRepository.getEntityManager());
		}
		return typeOrmStatementRunner(this.typeOrmUsageCounterRepository.manager);
	}

	/**
	 * Whether an add writes in a transaction: the caller's, handed over, or one the configured ORM's own manager is
	 * in. MikroORM's manager joins the transaction its context has open without being handed it.
	 */
	private writesInTransaction(manager: unknown): boolean {
		const isHandedOver = manager !== undefined && manager !== null;
		if (isHandedOver) {
			return true;
		}
		if (this.ormType === MultiORMEnum.MikroORM) {
			return this.mikroOrmUsageCounterRepository.getEntityManager().isInTransaction();
		}
		return this.typeOrmUsageCounterRepository.manager.queryRunner?.isTransactionActive === true;
	}
}

/**
 * Runs a statement, and runs it again when the database ends it in a deadlock, up to five runs in all, each after a
 * short random pause that grows with every deadlock so the statements that collided start apart. The database rolls
 * back the whole statement it picks as a deadlock's victim, so running it again cannot count it twice. Any other
 * error, and the fifth deadlock, is thrown as it came.
 */
async function runAgainOnDeadlock(runOnce: () => Promise<unknown>): Promise<void> {
	for (let attempt = 1; attempt < DEADLOCK_ATTEMPTS; attempt++) {
		try {
			await runOnce();
			return;
		} catch (error) {
			if (!isDeadlock(error)) {
				throw error;
			}
			await pause(randomInt(DEADLOCK_PAUSE_MIN_MS, DEADLOCK_PAUSE_MAX_MS + 1) * attempt);
		}
	}
	await runOnce();
}

/**
 * Whether the database ended a statement in a deadlock: MySQL's errno 1213 or `ER_LOCK_DEADLOCK`, or PostgreSQL's
 * `40P01`, on the error itself (TypeORM's `QueryFailedError` and MikroORM's `DeadlockException` copy them from the
 * driver's) or on the driver's error it wraps.
 */
function isDeadlock(error: unknown): boolean {
	const failure = error as IStatementFailure | null | undefined;
	return [failure, failure?.driverError].some(
		(candidate) => candidate?.errno === MYSQL_DEADLOCK_ERRNO || DEADLOCK_CODES.includes(String(candidate?.code))
	);
}

/** Resolves after `milliseconds`. */
function pause(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Runs statements through a TypeORM manager, which binds `$1` on PostgreSQL and `?` elsewhere. */
function typeOrmStatementRunner(manager: TypeOrmEntityManager): RunStatement {
	return (statement) => {
		const sql = prepareSQLQuery(statement.sql);
		const positional = toPositionalStatement(sql, statement.parameters);
		return manager.query(positional.sql, positional.parameters);
	};
}

/** Runs statements through a MikroORM manager, which fills `?` on every dialect and joins its transaction. */
function mikroOrmStatementRunner(manager: MikroOrmEntityManager): RunStatement {
	return (statement, method) => {
		const sql = prepareSQLQuery(statement.sql);
		const positional = toPositionalStatement(sql, statement.parameters, { questionMarks: true });
		return manager.execute(positional.sql, positional.parameters, method);
	};
}

/** The statement that inserts or adds to the day, week and month counters of one figure. */
function incrementStatement(input: IUsageMeterAddInput, tenantId: ID, at: Date): INamedStatement {
	const organizationId = input.organizationId ?? null;
	const subjectId = input.subjectId ?? null;
	const parameters: Record<string, unknown> = {
		tenantId,
		organizationId,
		organizationKey: organizationId ?? EMPTY_KEY,
		subjectKind: input.subjectKind,
		subjectId,
		subjectKey: subjectId ?? EMPTY_KEY,
		metric: input.metric,
		unit: input.unit,
		value: input.value,
		at: utcSecond(at)
	};
	const rows: string[] = [];
	for (const [index, grain] of GRAINS.entries()) {
		parameters[`id${index}`] = randomUUID();
		parameters[`grain${index}`] = grain;
		parameters[`windowStart${index}`] = windowStartOf(grain, at);
		rows.push(
			`(:id${index}, :tenantId, :organizationId, :organizationKey, :subjectKind, :subjectId, :subjectKey, :metric, :unit, :grain${index}, :windowStart${index}, :value, :at, :at)`
		);
	}
	const values = rows.join(', ');
	const increment = incrementClause();
	const sql = `INSERT INTO "usage_counter" (${INSERT_COLUMNS}) VALUES ${values}${increment}`;
	return { sql, parameters };
}

/** The configured dialect's way of adding to an existing counter. */
function incrementClause(): string {
	if (isPostgres()) {
		return POSTGRES_INCREMENT;
	}
	if (isMySQL()) {
		return MYSQL_INCREMENT;
	}
	return SQLITE_INCREMENT;
}

/** The statement that reads the counters a read asks for. */
function readStatement(input: IUsageMeterReadInput, tenantId: ID): INamedStatement {
	const to = input.to ?? input.from;
	const parameters: Record<string, unknown> = {
		tenantId,
		subjectKind: input.subjectKind,
		metric: input.metric,
		grain: input.grain,
		fromWindow: windowStartOf(input.grain, input.from),
		toWindow: windowStartOf(input.grain, to)
	};
	const conditions = [
		'"tenantId" = :tenantId',
		'"subjectKind" = :subjectKind',
		'"metric" = :metric',
		'"grain" = :grain',
		'"windowStart" >= :fromWindow',
		'"windowStart" <= :toWindow'
	];
	if (input.organizationId !== undefined) {
		parameters.organizationKey = input.organizationId ?? EMPTY_KEY;
		conditions.push('"organizationKey" = :organizationKey');
	}
	if (input.subjectId !== undefined) {
		parameters.subjectKey = input.subjectId ?? EMPTY_KEY;
		conditions.push('"subjectKey" = :subjectKey');
	}
	if (input.unit !== undefined) {
		parameters.unit = input.unit;
		conditions.push('"unit" = :unit');
	}
	const where = conditions.join(' AND ');
	const sql = `SELECT ${READ_COLUMNS} FROM "usage_counter" WHERE ${where} ORDER BY "windowStart", "organizationKey", "subjectKey", "unit"`;
	return { sql, parameters };
}

/** A counter as the meter answers it, from the row a read returned. */
function toUsageCounter(row: IUsageCounterRow): IUsageCounter {
	return {
		tenantId: row.tenantId,
		organizationId: row.organizationId ?? null,
		subjectKind: row.subjectKind,
		subjectId: row.subjectId ?? null,
		metric: row.metric,
		unit: row.unit,
		grain: row.grain,
		windowStart: String(row.windowStart).slice(0, 10),
		value: Number(row.value),
		firstAt: fromUtcSecond(row.firstAt),
		lastAt: fromUtcSecond(row.lastAt)
	};
}

/**
 * The first day of the window that holds `at`, `YYYY-MM-DD`, in UTC: the day itself, the Monday of its week, or the
 * first of its month.
 */
function windowStartOf(grain: UsageGrainEnum, at: Date): string {
	const year = at.getUTCFullYear();
	const month = at.getUTCMonth();
	if (grain === UsageGrainEnum.MONTH) {
		return utcDay(Date.UTC(year, month, 1));
	}
	const day = at.getUTCDate();
	if (grain === UsageGrainEnum.WEEK) {
		const daysSinceMonday = (at.getUTCDay() + 6) % 7;
		return utcDay(Date.UTC(year, month, day - daysSinceMonday));
	}
	return utcDay(Date.UTC(year, month, day));
}

/** `YYYY-MM-DD` of a UTC time. */
function utcDay(time: number): string {
	return new Date(time).toISOString().slice(0, 10);
}

/** `YYYY-MM-DD HH:MM:SS` of a moment in UTC: the form the timestamps of a counter are written in. */
function utcSecond(at: Date): string {
	return at.toISOString().slice(0, 19).replace('T', ' ');
}

/** The moment a `YYYY-MM-DD HH:MM:SS` UTC timestamp names. */
function fromUtcSecond(value: string): Date {
	const isoTime = String(value).slice(0, 19).replace(' ', 'T');
	return new Date(`${isoTime}Z`);
}

/** The tenant counted for, in lower case: the one named, else the tenant of the current request. */
function resolveTenant(tenantId?: ID): ID {
	const resolved = tenantId ?? RequestContext.currentTenantId();
	if (!resolved) {
		throw new BadRequestException('A usage counter needs a tenant.');
	}
	if (!UUID_PATTERN.test(resolved)) {
		throw new BadRequestException('A usage counter names its tenant by its id.');
	}
	return resolved.toLowerCase();
}

/** The figure or read with its tenant, organization and subject in the one spelling the meter keys counters by. */
function inCanonicalSpelling<T extends ICounterIdentity>(input: T, tenantId: ID): T {
	return {
		...input,
		tenantId,
		organizationId: lowerCaseWhenUuid(input.organizationId),
		subjectId: lowerCaseWhenUuid(input.subjectId)
	};
}

/** A UUID in lower case; any other value as it is. */
function lowerCaseWhenUuid(value: string | null | undefined): string | null | undefined {
	if (typeof value !== 'string') {
		return value;
	}
	if (!UUID_PATTERN.test(value)) {
		return value;
	}
	return value.toLowerCase();
}

/** Refuses a figure the meter cannot count. */
function assertCountable(input: IUsageMeterAddInput): void {
	assertCounterName(input);
	assertUnit(input.unit);
	if (!Number.isFinite(input.value)) {
		throw new BadRequestException('A usage value must be a finite number.');
	}
	assertStorableValue(input.value);
}

/** Refuses a value the counter column would round or could not hold. */
function assertStorableValue(value: number): void {
	const isTooLarge = Math.abs(value) >= VALUE_LIMIT;
	const isTooPrecise = decimalPlaces(value) > VALUE_MAX_DECIMAL_PLACES;
	if (isTooLarge || isTooPrecise) {
		throw new BadRequestException(
			`A usage value has at most 19 digits before the point and ${VALUE_MAX_DECIMAL_PLACES} after it: round it to ${VALUE_MAX_DECIMAL_PLACES} decimal places before adding it.`
		);
	}
}

/** The decimal places of a number as JavaScript writes it, exponent notation included: `4e-10` has ten. */
function decimalPlaces(value: number): number {
	const [mantissa, exponent = '0'] = String(Math.abs(value)).split('e');
	const [, fraction = ''] = mantissa.split('.');
	const places = fraction.length - Number(exponent);
	return Math.max(places, 0);
}

/** Refuses a read the meter cannot answer. */
function assertReadable(input: IUsageMeterReadInput): void {
	assertCounterName(input);
	if (input.unit !== undefined) {
		assertUnit(input.unit);
	}
	if (!GRAINS.includes(input.grain)) {
		throw new BadRequestException(`A usage read needs a grain: ${GRAINS.join(', ')}.`);
	}
	assertValidDate(input.from, 'from');
	if (input.to === undefined) {
		return;
	}
	assertValidDate(input.to, 'to');
	if (input.to.getTime() < input.from.getTime()) {
		throw new BadRequestException('A usage read cannot end before it starts.');
	}
}

/** Refuses an organization, subject kind, subject or metric the table cannot hold in its one spelling. */
function assertCounterName(
	input: Pick<IUsageMeterAddInput, 'organizationId' | 'subjectKind' | 'subjectId' | 'metric'>
): void {
	if (typeof input.organizationId === 'string') {
		assertOrganizationId(input.organizationId);
	}
	if (!SUBJECT_KINDS.includes(input.subjectKind)) {
		throw new BadRequestException(`A usage subject kind is one of ${SUBJECT_KINDS.join(', ')}.`);
	}
	if (typeof input.subjectId === 'string') {
		assertSubjectId(input.subjectId);
	}
	assertMetric(input.metric);
}

/** Refuses an organization named by anything but its id. */
function assertOrganizationId(organizationId: string): void {
	if (!UUID_PATTERN.test(organizationId)) {
		throw new BadRequestException('A usage counter names its organization by its id.');
	}
}

/** Refuses a metric name outside lower-case ASCII, or longer than the table holds. */
function assertMetric(metric: UsageMetric): void {
	const name = String(metric ?? '');
	const isSpelledCanonically = NAME_PATTERN.test(name);
	const isTooLong = name.length > METRIC_MAX_LENGTH;
	if (!isSpelledCanonically || isTooLong) {
		throw new BadRequestException(
			`A usage metric is 1 to ${METRIC_MAX_LENGTH} characters of a-z, 0-9, ".", "_", ":" and "-".`
		);
	}
}

/** Refuses a subject id that is neither a UUID nor a name in lower-case ASCII, or longer than the table holds. */
function assertSubjectId(subjectId: string): void {
	const isUuid = UUID_PATTERN.test(subjectId);
	const isName = NAME_PATTERN.test(subjectId);
	const isSpelledCanonically = isUuid || isName;
	const isTooLong = subjectId.length > SUBJECT_ID_MAX_LENGTH;
	if (!isSpelledCanonically || isTooLong) {
		throw new BadRequestException(
			`A usage subject id is a UUID, or 1 to ${SUBJECT_ID_MAX_LENGTH} characters of a-z, 0-9, ".", "_", ":" and "-".`
		);
	}
}

/** Refuses a unit other than upper-case letters, at most eight. */
function assertUnit(unit: UsageUnit): void {
	if (!UNIT_PATTERN.test(String(unit))) {
		throw new BadRequestException('A usage unit is COUNT, TOKENS or a currency code.');
	}
}

/** Refuses a moment that is not a valid date. */
function assertValidDate(value: Date, name: string): void {
	const isDate = value instanceof Date;
	if (!isDate || Number.isNaN(value.getTime())) {
		throw new BadRequestException(`A usage "${name}" must be a valid date.`);
	}
}
