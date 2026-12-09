import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EventOutboxStatus, WebhookDeliveryStatus } from '@gauzy/contracts';
import {
	IAdminBacklogCards,
	IAdminBacklogCount,
	IAdminConsumerBacklog,
	IAdminEndpointBacklog,
	IAdminOutboxBacklog,
	IAdminWebhookBacklog
} from './admin-workers.types';

/** The most consumers and endpoints a card lists: the most lagging consumers, the endpoints failing most. */
export const BACKLOG_ROWS_SHOWN = 50;

/** The statuses of a row still to be handed on, as the dispatch and the retry passes read them. */
const PENDING_STATUS: string = EventOutboxStatus.PENDING;
const FAILING_STATUS: string = EventOutboxStatus.FAILED;
const FAILING_STATUSES = new Set<string>([EventOutboxStatus.FAILED, WebhookDeliveryStatus.FAILED]);

/** A text instant with no zone: how SQLite hands back what TypeORM stored, in UTC. */
const ZONELESS_INSTANT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

/** A table's waiting rows of one status, as the database answers them: a count may come back as text. */
interface IStatusRow {
	status: string;
	total: number | string;
	oldestAt: Date | string | null;
}

/** One consumer's or endpoint's waiting rows, as the database answers them. */
interface IRankedRow {
	failing: number | string;
	total: number | string;
	oldestAt: Date | string | null;
	consumerKey?: string;
	subscriptionId?: string;
	tenantId?: string | null;
}

/** How a ranked list is grouped, kept and ordered. */
interface IRanking {
	table: string;
	keyColumns: string[];
	failingOnly: boolean;
	orderBy: string;
}

/** The values of one statement's placeholders, in the order the statement names them. */
class StatementValues {
	readonly values: string[] = [];

	constructor(private readonly dataSource: DataSource) {}

	placeholderFor(value: string): string {
		const index = this.values.length;
		this.values.push(value);
		return this.dataSource.driver.createParameter(`p${index}`, index);
	}
}

function instantOf(value: Date | string | null): Date | null {
	if (value === null) {
		return null;
	}
	if (value instanceof Date) {
		return value;
	}
	if (ZONELESS_INSTANT.test(value)) {
		return new Date(`${value.replace(' ', 'T')}Z`);
	}
	return new Date(value);
}

function earliest(left: Date | null, right: Date | null): Date | null {
	if (!left) {
		return right;
	}
	if (!right) {
		return left;
	}
	if (right.getTime() < left.getTime()) {
		return right;
	}
	return left;
}

function countOf(rows: IStatusRow[]): IAdminBacklogCount {
	const count: IAdminBacklogCount = { pending: 0, failing: 0, oldestAt: null };
	for (const row of rows) {
		const total = Number(row.total);
		if (FAILING_STATUSES.has(row.status)) {
			count.failing += total;
		} else {
			count.pending += total;
		}
		count.oldestAt = earliest(count.oldestAt, instantOf(row.oldestAt));
	}
	return count;
}

function rankedCountOf(row: IRankedRow): IAdminBacklogCount {
	const failing = Number(row.failing);
	return { pending: Number(row.total) - failing, failing, oldestAt: instantOf(row.oldestAt) };
}

function toConsumer(row: IRankedRow): IAdminConsumerBacklog {
	return { consumerKey: row.consumerKey, ...rankedCountOf(row) };
}

function toEndpoint(row: IRankedRow): IAdminEndpointBacklog {
	return { subscriptionId: row.subscriptionId, tenantId: row.tenantId ?? null, ...rankedCountOf(row) };
}

/**
 * The outbox and webhook backlog cards: how many events wait to be dispatched, how far behind each consumer is,
 * and which webhook endpoints fail, across every tenant.
 *
 * Counts only, read from the existing tables with no payload, body or address. A row counts while the dispatch or
 * the retry pass still has it to hand on (`PENDING`, or `FAILED` with another attempt scheduled), as those passes
 * read it: soft-deleted rows aside. Terminal rows are the dead letters' concern.
 *
 * Read through the TypeORM connection both ORM modes keep. A card's totals are counted per status over the whole
 * table; its list is ranked and cut by the database, so at most {@link BACKLOG_ROWS_SHOWN} groups reach the API.
 */
@Injectable()
export class BacklogCardsService {
	constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

	async read(): Promise<IAdminBacklogCards> {
		const outbox = await this.readOutbox();
		const webhooks = await this.readWebhooks();
		return { outbox, webhooks };
	}

	private async readOutbox(): Promise<IAdminOutboxBacklog> {
		const totals = await this.totalsOf('event_outbox');
		const consumers = await this.rankedRows({
			table: 'event_delivery',
			keyColumns: ['consumerKey'],
			failingOnly: false,
			orderBy: `${this.q('oldestAt')} ASC, ${this.q('consumerKey')} ASC`
		});
		return { ...totals, consumers: consumers.map(toConsumer) };
	}

	private async readWebhooks(): Promise<IAdminWebhookBacklog> {
		const totals = await this.totalsOf('webhook_delivery');
		const endpoints = await this.rankedRows({
			table: 'webhook_delivery',
			keyColumns: ['subscriptionId', 'tenantId'],
			failingOnly: true,
			orderBy: `${this.q('failing')} DESC, ${this.q('subscriptionId')} ASC`
		});
		return { ...totals, endpoints: endpoints.map(toEndpoint) };
	}

	/** The table's waiting rows counted per status, with the oldest instant of each. */
	private async totalsOf(table: string): Promise<IAdminBacklogCount> {
		const values = new StatementValues(this.dataSource);
		const status = this.q('status');
		const statement = [
			`SELECT ${status}, COUNT(*) AS ${this.q('total')}, MIN(${this.q('createdAt')}) AS ${this.q('oldestAt')}`,
			`FROM ${this.q(table)}`,
			this.waitingRowsWhere(values),
			`GROUP BY ${status}`
		].join(' ');
		const rows: IStatusRow[] = await this.dataSource.query(statement, values.values);
		return countOf(rows);
	}

	/** The first groups of the ranking, each with its failing and total counts and its oldest instant. */
	private rankedRows(ranking: IRanking): Promise<IRankedRow[]> {
		const values = new StatementValues(this.dataSource);
		const keys = ranking.keyColumns.map((column) => this.q(column)).join(', ');
		const select = [
			`SELECT ${keys}, ${this.failingSum(values)} AS ${this.q('failing')}, COUNT(*) AS ${this.q('total')},`,
			`MIN(${this.q('createdAt')}) AS ${this.q('oldestAt')}`
		].join(' ');
		const statement = [
			select,
			`FROM ${this.q(ranking.table)}`,
			this.waitingRowsWhere(values),
			`GROUP BY ${keys}`,
			this.failingOnlyHaving(ranking, values),
			`ORDER BY ${ranking.orderBy}`,
			`LIMIT ${BACKLOG_ROWS_SHOWN}`
		];
		return this.dataSource.query(statement.filter(Boolean).join(' '), values.values);
	}

	private waitingRowsWhere(values: StatementValues): string {
		const pending = values.placeholderFor(PENDING_STATUS);
		const failing = values.placeholderFor(FAILING_STATUS);
		return `WHERE ${this.q('status')} IN (${pending}, ${failing}) AND ${this.q('deletedAt')} IS NULL`;
	}

	private failingSum(values: StatementValues): string {
		const failing = values.placeholderFor(FAILING_STATUS);
		return `SUM(CASE WHEN ${this.q('status')} = ${failing} THEN 1 ELSE 0 END)`;
	}

	/** PostgreSQL reads no output name in `HAVING`, so the sum is stated again. */
	private failingOnlyHaving(ranking: IRanking, values: StatementValues): string {
		if (!ranking.failingOnly) {
			return '';
		}
		return `HAVING ${this.failingSum(values)} > 0`;
	}

	private q(name: string): string {
		return this.dataSource.driver.escape(name);
	}
}
