/**
 * The statements the backlog cards send, as PostgreSQL and MySQL drivers spell them: the consumer and endpoint lists
 * are ranked and cut by the database, so at most `BACKLOG_ROWS_SHOWN` groups reach the API.
 */
import { DataSource } from 'typeorm';
import { BACKLOG_ROWS_SHOWN, BacklogCardsService } from './backlog-cards.service';

interface IDialect {
	name: string;
	escape: (name: string) => string;
	createParameter: (name: string, index: number) => string;
	placeholdersIn: (statement: string) => number;
}

const POSTGRES: IDialect = {
	name: 'PostgreSQL',
	escape: (name) => `"${name}"`,
	createParameter: (_name, index) => `$${index + 1}`,
	placeholdersIn: (statement) => new Set(statement.match(/\$\d+/g) ?? []).size
};

const MYSQL: IDialect = {
	name: 'MySQL',
	escape: (name) => `\`${name}\``,
	createParameter: () => '?',
	placeholdersIn: (statement) => (statement.match(/\?/g) ?? []).length
};

interface ISentStatement {
	statement: string;
	values: unknown[];
}

async function statementsSentOn(dialect: IDialect): Promise<ISentStatement[]> {
	const query = jest.fn(async (_statement: string, _values: unknown[]) => []);
	const dataSource = { driver: { escape: dialect.escape, createParameter: dialect.createParameter }, query };
	await new BacklogCardsService(dataSource as unknown as DataSource).read();
	return query.mock.calls.map(([statement, values]) => ({ statement, values }));
}

function statementOn(sent: ISentStatement[], table: string, groupedBy: string): ISentStatement {
	return sent.find((call) => {
		const readsTable = call.statement.includes(`FROM ${table}`);
		const groupsByKey = call.statement.includes(`GROUP BY ${groupedBy}`);
		return readsTable && groupsByKey;
	});
}

describe.each([POSTGRES, MYSQL])('BacklogCardsService statements on $name', (dialect) => {
	const q = dialect.escape;

	it('ranks the consumers by their oldest waiting delivery and lets the database return the first ones only', async () => {
		const sent = await statementsSentOn(dialect);
		const consumers = statementOn(sent, q('event_delivery'), q('consumerKey'));

		expect(consumers.statement).toContain(`ORDER BY ${q('oldestAt')} ASC, ${q('consumerKey')} ASC`);
		expect(consumers.statement.endsWith(`LIMIT ${BACKLOG_ROWS_SHOWN}`)).toBe(true);
		expect(dialect.placeholdersIn(consumers.statement)).toBe(consumers.values.length);
	});

	it('keeps the failing endpoints, the most failing first, and lets the database return the first ones only', async () => {
		const sent = await statementsSentOn(dialect);
		const endpoints = statementOn(sent, q('webhook_delivery'), q('subscriptionId'));

		expect(endpoints.statement).toContain('HAVING SUM(CASE WHEN');
		expect(endpoints.statement).toContain(`ORDER BY ${q('failing')} DESC, ${q('subscriptionId')} ASC`);
		expect(endpoints.statement.endsWith(`LIMIT ${BACKLOG_ROWS_SHOWN}`)).toBe(true);
		expect(dialect.placeholdersIn(endpoints.statement)).toBe(endpoints.values.length);
	});

	it('still counts every waiting row for the card totals, with no limit', async () => {
		const sent = await statementsSentOn(dialect);
		const totals = sent.filter((call) => call.statement.includes(`GROUP BY ${q('status')}`));

		expect(totals.map((call) => call.statement.includes(`FROM ${q('event_outbox')}`))).toContain(true);
		expect(totals.map((call) => call.statement.includes(`FROM ${q('webhook_delivery')}`))).toContain(true);
		for (const call of totals) {
			expect(call.statement).not.toContain('LIMIT');
			expect(dialect.placeholdersIn(call.statement)).toBe(call.values.length);
		}
	});
});
