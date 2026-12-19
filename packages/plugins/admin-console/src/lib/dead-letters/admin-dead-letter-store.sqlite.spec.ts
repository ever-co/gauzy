/**
 * A dead letter leaves `NEW` once across processes: two API nodes, each with its own connection to one SQLite
 * database, read the same letter new and change it at the same moment, and the database lets exactly one of them,
 * because the status is compared and set in the one statement that changes it.
 *
 * The table is the kernel's own migration; the store is the real one over a TypeORM repository of the table.
 * `@gauzy/core` is the kernel's CRUD base and the dead-letter rules the store uses: its barrel boots the whole
 * application graph.
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, EntitySchema } from 'typeorm';
import { DeadLetterStatus } from '@gauzy/contracts';
import { CreateSchedulerJobTables1791000000096 } from '@gauzy/core/src/lib/database/migrations/1791000000096-CreateSchedulerJobTables';
import { AdminDeadLetterStoreService } from './admin-dead-letter-store.service';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';
const ACME = '11111111-1111-4111-8111-111111111111';
const GLOBEX = '22222222-2222-4222-8222-222222222222';

/** What node A wrote when it won the race, what node B wrote otherwise. */
function byWinner<T>(wonByA: boolean, onA: T, onB: T): T {
	if (wonByA) {
		return onA;
	}
	return onB;
}

/** The dead-letter columns as the store reads and writes them. */
const DEAD_LETTERS = new EntitySchema<Record<string, unknown>>({
	name: 'JobDeadLetter',
	tableName: 'job_dead_letter',
	columns: {
		id: { type: 'varchar', primary: true },
		createdAt: { type: 'datetime', createDate: true },
		updatedAt: { type: 'datetime', updateDate: true },
		deletedAt: { type: 'datetime', nullable: true },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		queueName: { type: 'varchar' },
		jobId: { type: 'varchar', nullable: true },
		jobName: { type: 'varchar' },
		payload: { type: 'simple-json' },
		status: { type: 'varchar' },
		attemptCount: { type: 'int' },
		failedAt: { type: 'datetime' },
		lastError: { type: 'text', nullable: true },
		replayedAt: { type: 'datetime', nullable: true },
		replayedByUserId: { type: 'varchar', nullable: true },
		discardedAt: { type: 'datetime', nullable: true },
		discardedReason: { type: 'varchar', nullable: true },
		metadata: { type: 'simple-json', nullable: true }
	}
});

describe('AdminDeadLetterStoreService on two nodes sharing one database', () => {
	let dbPath: string;
	let nodeA: DataSource;
	let nodeB: DataSource;
	let sequence = 0;

	const connect = async (): Promise<DataSource> => {
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			entities: [DEAD_LETTERS],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		return dataSource;
	};

	const storeOn = (dataSource: DataSource) =>
		new AdminDeadLetterStoreService(dataSource.getRepository(DEAD_LETTERS) as never, {} as never);

	const newLetter = async (tenantId: string, failedAt: string): Promise<string> => {
		sequence += 1;
		const id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
		await nodeA.getRepository(DEAD_LETTERS).insert({
			id,
			tenantId,
			queueName: 'inbox-delivery',
			jobId: `inbox-delivery-${sequence}`,
			jobName: 'inbox.deliver',
			payload: { tenantId, messageId: `m-${sequence}` },
			status: DeadLetterStatus.NEW,
			attemptCount: 5,
			failedAt: new Date(failedAt),
			metadata: { stack: 'Error: provider down' }
		});
		return id;
	};

	const rowOf = async (id: string) => {
		const [row] = await nodeB.getRepository(DEAD_LETTERS).find({ where: { id } });
		return row;
	};

	const readOn = async (dataSource: DataSource, id: string) => {
		const [row] = await storeOn(dataSource).findByIds([id]);
		return row as never;
	};

	beforeEach(async () => {
		dbPath = path.join(
			os.tmpdir(),
			`gauzy-admin-dead-letter-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`
		);
		nodeA = await connect();
		const queryRunner = nodeA.createQueryRunner();
		await new CreateSchedulerJobTables1791000000096().up(queryRunner);
		await queryRunner.release();
		nodeB = await connect();
	});

	afterEach(async () => {
		await nodeA.destroy();
		await nodeB.destroy();
		fs.rmSync(dbPath, { force: true });
	});

	it('lets one of two nodes that both read the letter new replay it', async () => {
		const id = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		const readByA = await readOn(nodeA, id);
		const readByB = await readOn(nodeB, id);
		const replayedAt = new Date('2026-03-02T10:00:00.000Z');

		const marked = await Promise.all([
			storeOn(nodeA).markReplayed(readByA, { replayedAt, replayedByUserId: MARIE, replayedJobId: 'job-a' }),
			storeOn(nodeB).markReplayed(readByB, { replayedAt, replayedByUserId: ZOE, replayedJobId: 'job-b' })
		]);

		expect(marked.filter(Boolean)).toHaveLength(1);
		const winner = byWinner(marked[0], { user: MARIE, job: 'job-a' }, { user: ZOE, job: 'job-b' });
		const row = await rowOf(id);
		expect(row.status).toBe(DeadLetterStatus.REPLAYED);
		expect(row.replayedByUserId).toBe(winner.user);
		expect(row.metadata).toEqual({ stack: 'Error: provider down', replayedJobId: winner.job });
	});

	it('lets a replay or a discard of the same letter win, never both', async () => {
		const id = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		const readByA = await readOn(nodeA, id);
		const readByB = await readOn(nodeB, id);
		const at = new Date('2026-03-02T10:00:00.000Z');

		const marked = await Promise.all([
			storeOn(nodeA).markReplayed(readByA, { replayedAt: at, replayedByUserId: MARIE }),
			storeOn(nodeB).markDiscarded(readByB, { discardedAt: at, reason: 'Duplicate', discardedByUserId: ZOE })
		]);

		expect(marked.filter(Boolean)).toHaveLength(1);
		const expectedStatus = byWinner(marked[0], DeadLetterStatus.REPLAYED, DeadLetterStatus.DISCARDED);
		expect((await rowOf(id)).status).toBe(expectedStatus);
	});

	it('records who discarded the letter and why, and keeps the row', async () => {
		const id = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		const discardedAt = new Date('2026-03-02T10:00:00.000Z');

		const marked = await storeOn(nodeA).markDiscarded(await readOn(nodeA, id), {
			discardedAt,
			reason: 'Customer account closed',
			discardedByUserId: MARIE
		});

		expect(marked).toBe(true);
		const row = await rowOf(id);
		expect(row.status).toBe(DeadLetterStatus.DISCARDED);
		expect(row.discardedReason).toBe('Customer account closed');
		expect(new Date(row.discardedAt as string).getTime()).toBe(discardedAt.getTime());
		expect(row.metadata).toEqual({ stack: 'Error: provider down', discardedByUserId: MARIE });
	});

	it('lists the letters of every tenant, newest failure first, by status', async () => {
		const older = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		const newer = await newLetter(GLOBEX, '2026-03-03T09:00:00.000Z');
		const discarded = await newLetter(GLOBEX, '2026-03-02T09:00:00.000Z');
		await storeOn(nodeA).markDiscarded(await readOn(nodeA, discarded), {
			discardedAt: new Date(),
			reason: 'Duplicate'
		});

		const all = await storeOn(nodeB).listPage({});
		const waiting = await storeOn(nodeB).listPage({ status: DeadLetterStatus.NEW, limit: 1 });

		expect(all.items.map((row) => row.id)).toEqual([newer, discarded, older]);
		expect(all.total).toBe(3);
		expect(waiting.items.map((row) => row.id)).toEqual([newer]);
		expect(waiting.total).toBe(2);
	});

	it('reads a failure window from its start, included, to its end, left out', async () => {
		const atStart = await newLetter(ACME, '2026-03-01T00:00:00.000Z');
		const inside = await newLetter(GLOBEX, '2026-03-01T12:00:00.000Z');
		await newLetter(ACME, '2026-03-02T00:00:00.000Z');
		const failedAfter = new Date('2026-03-01T00:00:00.000Z');
		const failedBefore = new Date('2026-03-02T00:00:00.000Z');

		const window = await storeOn(nodeB).listPage({ failedAfter, failedBefore });
		const untilEnd = await storeOn(nodeB).listPage({ failedBefore });

		expect(window.items.map((row) => row.id)).toEqual([inside, atStart]);
		expect(window.total).toBe(2);
		expect(untilEnd.items.map((row) => row.id)).toEqual([inside, atStart]);
	});

	it('reads the letters that failed since an instant, oldest first, whatever was done with them since', async () => {
		const before = await newLetter(ACME, '2026-03-01T08:59:59.999Z');
		const discarded = await newLetter(GLOBEX, '2026-03-01T09:00:00.000Z');
		const later = await newLetter(ACME, '2026-03-01T09:05:00.000Z');
		await nodeA.getRepository(DEAD_LETTERS).update({ id: discarded }, { status: DeadLetterStatus.DISCARDED });

		const read = await storeOn(nodeB).listFailedSince(new Date('2026-03-01T09:00:00.000Z'), 10);

		expect(read.map((letter) => letter.id)).toEqual([discarded, later]);
		expect(read.map((letter) => letter.id)).not.toContain(before);
	});

	it('leaves out the letters already read, so the letters of one instant are read past a full page', async () => {
		const first = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		const second = await newLetter(GLOBEX, '2026-03-01T09:00:00.000Z');
		const third = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		const instant = new Date('2026-03-01T09:00:00.000Z');

		const page = await storeOn(nodeA).listFailedSince(instant, 2);
		const next = await storeOn(nodeA).listFailedSince(instant, 2, [first, second]);

		expect(page.map((letter) => letter.id)).toEqual([first, second]);
		expect(next.map((letter) => letter.id)).toEqual([third]);
	});

	it('reads at most the number of letters asked for, the oldest ones', async () => {
		const first = await newLetter(ACME, '2026-03-01T09:00:00.000Z');
		await newLetter(ACME, '2026-03-01T09:01:00.000Z');

		const read = await storeOn(nodeA).listFailedSince(new Date('2026-03-01T00:00:00.000Z'), 1);

		expect(read.map((letter) => letter.id)).toEqual([first]);
	});
});
