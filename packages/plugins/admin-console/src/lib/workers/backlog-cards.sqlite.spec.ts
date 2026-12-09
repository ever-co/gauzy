/**
 * The outbox and webhook backlog cards, read on a real SQLite database holding the outbox, consumer delivery and
 * webhook delivery tables with the columns the read uses. Instants are stored as TypeORM stores them on SQLite:
 * UTC text with no zone.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { IAdminConsumerBacklog, IAdminEndpointBacklog } from './admin-workers.types';
import { BACKLOG_ROWS_SHOWN, BacklogCardsService } from './backlog-cards.service';

const ACME = 'tenant-acme';
const GLOBEX = 'tenant-globex';
const ACME_HOOK = '0b7e1c2a-0000-4000-8000-000000000001';
const GLOBEX_HOOK = '0b7e1c2a-0000-4000-8000-000000000002';
const QUIET_HOOK = '0b7e1c2a-0000-4000-8000-000000000003';

interface IRow {
	status: string;
	createdAt: string;
	tenantId?: string;
	deletedAt?: string;
	consumerKey?: string;
	subscriptionId?: string;
}

describe('BacklogCardsService on SQLite', () => {
	let dataSource: DataSource;
	let dbPath: string;
	let sequence = 0;

	const insert = async (table: string, row: IRow) => {
		sequence += 1;
		const values = { id: `row-${sequence}`, tenantId: ACME, deletedAt: null, ...row };
		const columns = Object.keys(values);
		const names = columns.map((column) => `"${column}"`).join(', ');
		const marks = columns.map(() => '?').join(', ');
		await dataSource.query(`INSERT INTO "${table}" (${names}) VALUES (${marks})`, Object.values(values));
	};

	const cards = () => new BacklogCardsService(dataSource).read();

	beforeEach(async () => {
		dbPath = path.join(os.tmpdir(), `gauzy-admin-backlog-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({ type: 'better-sqlite3', database: dbPath, synchronize: false, logging: false });
		await dataSource.initialize();
		const common =
			'"id" varchar PRIMARY KEY NOT NULL, "tenantId" varchar, "status" varchar NOT NULL, "createdAt" datetime NOT NULL, "deletedAt" datetime';
		await dataSource.query(`CREATE TABLE "event_outbox" (${common}, "payload" text)`);
		await dataSource.query(`CREATE TABLE "event_delivery" (${common}, "consumerKey" varchar NOT NULL)`);
		await dataSource.query(`CREATE TABLE "webhook_delivery" (${common}, "subscriptionId" varchar NOT NULL)`);
	});

	afterEach(async () => {
		await dataSource.destroy();
		fs.rmSync(dbPath, { force: true });
	});

	it('answers empty cards while nothing waits', async () => {
		await expect(cards()).resolves.toEqual({
			outbox: { pending: 0, failing: 0, oldestAt: null, consumers: [] },
			webhooks: { pending: 0, failing: 0, oldestAt: null, endpoints: [] }
		});
	});

	it('counts the events still to dispatch across tenants, with the oldest, and leaves the others out', async () => {
		await insert('event_outbox', { status: 'PENDING', createdAt: '2026-11-30 08:55:00.000' });
		await insert('event_outbox', { status: 'PENDING', createdAt: '2026-11-30 08:58:00.000', tenantId: GLOBEX });
		await insert('event_outbox', { status: 'FAILED', createdAt: '2026-11-30 08:50:00.250' });
		await insert('event_outbox', { status: 'PUBLISHED', createdAt: '2026-11-30 07:00:00.000' });
		await insert('event_outbox', { status: 'DEAD', createdAt: '2026-11-30 06:00:00.000' });
		await insert('event_outbox', {
			status: 'PENDING',
			createdAt: '2026-11-30 05:00:00.000',
			deletedAt: '2026-11-30 05:30:00.000'
		});

		const { outbox } = await cards();

		expect(outbox).toEqual(
			expect.objectContaining({ pending: 2, failing: 1, oldestAt: new Date('2026-11-30T08:50:00.250Z') })
		);
	});

	it("counts each consumer's unacknowledged deliveries, the most lagging consumer first", async () => {
		await insert('event_delivery', {
			consumerKey: 'subscriber:search-index',
			status: 'PENDING',
			createdAt: '2026-11-30 08:59:00.000'
		});
		await insert('event_delivery', {
			consumerKey: `webhook:${ACME_HOOK}`,
			status: 'FAILED',
			createdAt: '2026-11-30 08:40:00.000'
		});
		await insert('event_delivery', {
			consumerKey: `webhook:${ACME_HOOK}`,
			status: 'PENDING',
			createdAt: '2026-11-30 08:45:00.000'
		});
		await insert('event_delivery', {
			consumerKey: 'subscriber:search-index',
			status: 'PUBLISHED',
			createdAt: '2026-11-30 07:00:00.000'
		});

		const { outbox } = await cards();

		expect(outbox.consumers).toEqual([
			{
				consumerKey: `webhook:${ACME_HOOK}`,
				pending: 1,
				failing: 1,
				oldestAt: new Date('2026-11-30T08:40:00.000Z')
			},
			{
				consumerKey: 'subscriber:search-index',
				pending: 1,
				failing: 0,
				oldestAt: new Date('2026-11-30T08:59:00.000Z')
			}
		]);
	});

	it('counts every webhook delivery still to make, and lists only the endpoints that fail, most failing first', async () => {
		await insert('webhook_delivery', {
			subscriptionId: ACME_HOOK,
			status: 'FAILED',
			createdAt: '2026-11-30 08:30:00.000'
		});
		await insert('webhook_delivery', {
			subscriptionId: GLOBEX_HOOK,
			tenantId: GLOBEX,
			status: 'FAILED',
			createdAt: '2026-11-30 08:20:00.000'
		});
		await insert('webhook_delivery', {
			subscriptionId: GLOBEX_HOOK,
			tenantId: GLOBEX,
			status: 'FAILED',
			createdAt: '2026-11-30 08:25:00.000'
		});
		await insert('webhook_delivery', {
			subscriptionId: GLOBEX_HOOK,
			tenantId: GLOBEX,
			status: 'PENDING',
			createdAt: '2026-11-30 08:35:00.000'
		});
		await insert('webhook_delivery', {
			subscriptionId: QUIET_HOOK,
			status: 'PENDING',
			createdAt: '2026-11-30 08:10:00.000'
		});
		await insert('webhook_delivery', {
			subscriptionId: ACME_HOOK,
			status: 'DELIVERED',
			createdAt: '2026-11-30 07:00:00.000'
		});
		await insert('webhook_delivery', {
			subscriptionId: ACME_HOOK,
			status: 'DEAD',
			createdAt: '2026-11-30 06:00:00.000'
		});

		const { webhooks } = await cards();

		expect(webhooks).toEqual({
			pending: 2,
			failing: 3,
			oldestAt: new Date('2026-11-30T08:10:00.000Z'),
			endpoints: [
				{
					subscriptionId: GLOBEX_HOOK,
					tenantId: GLOBEX,
					pending: 1,
					failing: 2,
					oldestAt: new Date('2026-11-30T08:20:00.000Z')
				},
				{
					subscriptionId: ACME_HOOK,
					tenantId: ACME,
					pending: 0,
					failing: 1,
					oldestAt: new Date('2026-11-30T08:30:00.000Z')
				}
			]
		});
	});

	it('answers no payload: only keys, counts and instants', async () => {
		await insert('event_outbox', { status: 'PENDING', createdAt: '2026-11-30 08:55:00.000' });

		const { outbox } = await cards();

		expect(Object.keys(outbox).sort()).toEqual(['consumers', 'failing', 'oldestAt', 'pending']);
	});

	it(`lists at most ${BACKLOG_ROWS_SHOWN} consumers, the most lagging ones`, async () => {
		const consumers = BACKLOG_ROWS_SHOWN + 5;
		for (let index = 0; index < consumers; index += 1) {
			const minute = String(index % 60).padStart(2, '0');
			await insert('event_delivery', {
				consumerKey: `subscriber:consumer-${index}`,
				status: 'PENDING',
				createdAt: `2026-11-30 08:${minute}:00.000`
			});
		}

		const { outbox } = await cards();

		expect(outbox.consumers).toHaveLength(BACKLOG_ROWS_SHOWN);
		expect(outbox.consumers[0].oldestAt).toEqual(new Date('2026-11-30T08:00:00.000Z'));
	});

	it(`answers the same first ${BACKLOG_ROWS_SHOWN} endpoints and consumers as ranking every group in memory`, async () => {
		const groups = BACKLOG_ROWS_SHOWN + 10;
		const endpoints: IAdminEndpointBacklog[] = [];
		const consumers: IAdminConsumerBacklog[] = [];
		for (let index = 0; index < groups; index += 1) {
			const subscriptionId = `0b7e1c2a-0000-4000-8000-${String(index).padStart(12, '0')}`;
			const failing = (index * 7) % 5;
			const pending = index % 3;
			const second = String(index % 60).padStart(2, '0');
			const createdAt = `2026-11-30 08:${String(59 - (index % 60)).padStart(2, '0')}:${second}.000`;
			for (let row = 0; row < failing; row += 1) {
				await insert('webhook_delivery', { subscriptionId, status: 'FAILED', createdAt });
			}
			for (let row = 0; row < pending; row += 1) {
				await insert('webhook_delivery', { subscriptionId, status: 'PENDING', createdAt });
			}
			await insert('event_delivery', { consumerKey: `webhook:${subscriptionId}`, status: 'PENDING', createdAt });
			const oldestAt = new Date(`${createdAt.replace(' ', 'T')}Z`);
			endpoints.push({ subscriptionId, tenantId: ACME, pending, failing, oldestAt });
			consumers.push({ consumerKey: `webhook:${subscriptionId}`, pending: 1, failing: 0, oldestAt });
		}
		const expectedEndpoints = endpoints
			.filter((endpoint) => endpoint.failing > 0)
			.sort(
				(left, right) => right.failing - left.failing || left.subscriptionId.localeCompare(right.subscriptionId)
			)
			.slice(0, BACKLOG_ROWS_SHOWN);
		const expectedConsumers = consumers
			.sort(
				(left, right) =>
					left.oldestAt.getTime() - right.oldestAt.getTime() ||
					left.consumerKey.localeCompare(right.consumerKey)
			)
			.slice(0, BACKLOG_ROWS_SHOWN);

		const { outbox, webhooks } = await cards();

		expect(webhooks.endpoints).toEqual(expectedEndpoints);
		expect(outbox.consumers).toEqual(expectedConsumers);
		expect(webhooks.failing).toBe(endpoints.reduce((sum, endpoint) => sum + endpoint.failing, 0));
		expect(webhooks.pending).toBe(endpoints.reduce((sum, endpoint) => sum + endpoint.pending, 0));
	});
});
