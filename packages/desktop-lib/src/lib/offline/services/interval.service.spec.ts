// A real SQLite database in memory, with the table the desktop's own migrations build: whether a slot is stored is up to
// the table's NOT NULL columns, which a fake would not have.
const database: { connection: Knex | null } = { connection: null };
jest.mock('electron', () => ({ app: { getPath: () => '', getVersion: () => '0.0.0' }, shell: {} }), { virtual: true });
jest.mock('@sentry/electron/main', () => ({ captureException: jest.fn() }), { virtual: true });
jest.mock('../../desktop-store', () => ({ LocalStore: { getStore: jest.fn() } }));
jest.mock('../databases', () => ({
	ProviderFactory: {
		instance: {
			get connection() {
				return database.connection;
			}
		}
	}
}));
jest.mock('../desktop-offline-mode-handler', () => ({ DesktopOfflineModeHandler: { instance: {} } }));
jest.mock('./timer.service', () => ({ TimerService: jest.fn() }));
jest.mock('./user.service', () => ({ UserService: jest.fn() }));

import knex, { Knex } from 'knex';
import * as createTable from '../databases/migrations/20230103174031_create-table-interval';
import * as nullableProject from '../databases/migrations/20230107161924_alter-table-interval';
import * as nullableRemote from '../databases/migrations/20230107181635_alter-table-interval';
import * as screenshotsAsText from '../databases/migrations/20230107202317_alter-table-interval';
import * as deletedFlag from '../databases/migrations/20240203094747_alter-table-interval';
import { TABLE_NAME_INTERVALS } from '../dto';
import { Interval } from '../models/interval.model';
import { IntervalService } from './interval.service';

describe('IntervalService.create', () => {
	let service: IntervalService;

	beforeEach(async () => {
		database.connection = knex({
			client: 'better-sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true
		});
		for (const migration of [createTable, nullableProject, nullableRemote, screenshotsAsText, deletedFlag]) {
			await migration.up(database.connection);
		}
		await database.connection.schema.alterTable(TABLE_NAME_INTERVALS, (table) => table.integer('timerId'));
		service = new IntervalService();
	});

	afterEach(() => database.connection.destroy());

	/** The interval the main process stores for a time slot the timer window could not upload. */
	const failedSlot = (counts: Record<string, unknown>) => {
		const interval = new Interval({
			employeeId: 'employee-1',
			organizationId: 'organization-1',
			tenantId: 'tenant-1',
			duration: 600,
			activities: [{ title: 'Editor' }],
			startedAt: new Date('2026-12-01T08:00:00Z'),
			stoppedAt: new Date('2026-12-01T08:10:00Z'),
			synced: false,
			timerId: 1,
			...counts
		} as never);
		interval.screenshots = [];
		return interval.toObject();
	};
	const stored = () => database.connection(TABLE_NAME_INTERVALS).select('duration', 'keyboard', 'mouse', 'overall');

	it('stores a time slot that came without counts, with none', async () => {
		await service.create(failedSlot({}));

		await expect(stored()).resolves.toEqual([{ duration: 600, keyboard: 0, mouse: 0, overall: 0 }]);
	});

	it('stores the counts a time slot came with', async () => {
		await service.create(failedSlot({ keyboard: 120, mouse: 60, overall: 180 }));

		await expect(stored()).resolves.toEqual([{ duration: 600, keyboard: 120, mouse: 60, overall: 180 }]);
	});
});
