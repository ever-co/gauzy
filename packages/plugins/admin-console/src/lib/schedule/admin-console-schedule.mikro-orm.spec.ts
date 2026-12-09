/**
 * The console's passes under DB_ORM=mikro-orm, on a real MikroORM instance over SQLite whose global EntityManager
 * refuses every call outside a MikroORM request context, as the worker's does (`allowGlobalContext: false`). Each
 * pass's database work writes through it, as an injected repository does: refused unless the pass runs in a context.
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());
jest.mock('@gauzy/config', () => ({ getConfig: () => ({ plugins: [] }) }));

import { Logger } from '@nestjs/common';
import { EntityManager } from '@mikro-orm/core';
import { IJobExecution } from '@gauzy/contracts';
import {
	IMikroOrmOutsideRequest,
	mikroOrmOutsideRequest
} from '@gauzy/core/src/lib/core/testing/mikro-orm-outside-request';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { processScheduler, scheduledJob } from '../testing/scheduler-harness';
import { ADMIN_CONSOLE_POLL_MS, AdminConsoleScheduleBootstrap } from './admin-console-schedule.bootstrap';
import { AdminJobGate } from './admin-job-gate';
import { AdminRunRequestTaker } from './admin-run-request-taker';

const NODE = 'worker-a:41';

describe('AdminConsoleScheduleBootstrap under DB_ORM=mikro-orm', () => {
	const originalOrm = process.env.DB_ORM;
	let mikroOrm: IMikroOrmOutsideRequest;
	let warn: jest.SpyInstance;

	beforeEach(async () => {
		mikroOrm = await mikroOrmOutsideRequest();
		process.env.DB_ORM = 'mikro-orm';
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		for (const level of ['log', 'error', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
	});

	afterEach(async () => {
		if (originalOrm === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = originalOrm;
		}
		jest.useRealTimers();
		jest.restoreAllMocks();
		await mikroOrm.close();
	});

	it('runs every pass, the first reads included, in a MikroORM request context of its own', async () => {
		jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
		const written = new Map<string, EntityManager[]>();
		const writeFor = async (pass: string) => {
			const managers = written.get(pass) ?? [];
			managers.push(await mikroOrm.write());
			written.set(pass, managers);
		};
		let on = false;
		const usage = {
			isOn: () => on,
			refresh: async () => {
				await writeFor('usage');
				on = true;
				return on;
			}
		};
		const gate = new AdminJobGate({
			listControls: async () => {
				await writeFor('controls');
				return [];
			}
		} as never);
		const scheduler = processScheduler(
			[scheduledJob('event-outbox.dispatch')],
			new InMemoryTypeOrmRepository<IJobExecution>(),
			NODE
		);
		const requests = {
			listPending: async () => {
				await writeFor('run requests');
				return [];
			}
		};
		const taker = new AdminRunRequestTaker(scheduler, requests as never, NODE, mikroOrm.orm);
		const refresher = {
			noteRun: () => undefined,
			refreshRan: () => writeFor('job summaries'),
			refreshAll: () => writeFor('job summary sweep')
		};
		const writer = { beat: () => writeFor('heartbeat') };
		const bootstrap = new AdminConsoleScheduleBootstrap(
			scheduler,
			gate,
			refresher as never,
			usage as never,
			taker,
			writer as never,
			mikroOrm.orm
		);

		bootstrap.onModuleInit();
		await gate.beforeRun({ jobId: 'event-outbox.dispatch', trigger: 'SCHEDULED' });
		bootstrap.onApplicationBootstrap();
		await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_POLL_MS);
		await bootstrap.onModuleDestroy();

		expect(warn).not.toHaveBeenCalled();
		expect([...written.keys()].sort()).toEqual(
			['controls', 'heartbeat', 'job summaries', 'job summary sweep', 'run requests', 'usage'].sort()
		);
		const managers = [...written.values()].flat();
		expect(managers).not.toContain(mikroOrm.orm.em);
		expect(await mikroOrm.rows()).toBe(managers.length);
	});
});
