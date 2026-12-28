/**
 * What the reminder plugins contribute, read the way the platform reads them at boot, and the module graph they load:
 * it resolves with what an installation provides, with and without a queue root, and has no route of its own.
 */
jest.mock('@gauzy/core', () => {
	const { Module } = jest.requireActual('@nestjs/common');
	const double = jest.requireActual('./testing/reminder-core-double').reminderCoreDouble({
		tenantId: null,
		organizationId: null,
		userId: null,
		permissions: []
	});
	class EmployeeNotificationModule {}
	Module({ providers: [double.NotificationDispatcher], exports: [double.NotificationDispatcher] })(
		EmployeeNotificationModule
	);
	return { ...double, EmployeeNotificationModule };
});

import 'reflect-metadata';
import { Global, Module, Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getEntitiesFromPlugins, getMigrationsFromPlugins } from '@gauzy/plugin';

type PluginModule = typeof import('./reminders.plugin');
type ReminderModules = typeof import('./reminders.module');
type Workers = typeof import('./reminders.worker');
type ModuleEntry = Type | { module: Type; controllers?: Type[] };

const QUEUE_ENVIRONMENT = ['REDIS_ENABLED', 'SCHEDULER_QUEUE_ENABLED', 'WORKER_QUEUE_ENABLED'];

interface ILoaded {
	plugins: PluginModule;
	modules: ReminderModules;
	workers: Workers;
	/** Each load has classes of its own, the token of the database among them. */
	DataSource: Type;
}

/** The plugins of a process with or without a queue root: they read the environment when they are loaded. */
function load(queueRoot: boolean): ILoaded {
	const previous = QUEUE_ENVIRONMENT.map((name) => [name, process.env[name]] as const);
	for (const name of QUEUE_ENVIRONMENT) {
		delete process.env[name];
	}
	process.env['REDIS_ENABLED'] = String(queueRoot);
	let loaded: ILoaded | undefined;
	try {
		jest.isolateModules(() => {
			loaded = {
				plugins: require('./reminders.plugin'),
				modules: require('./reminders.module'),
				workers: require('./reminders.worker'),
				DataSource: require('typeorm').DataSource
			};
		});
	} finally {
		for (const [name, value] of previous) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
	}
	return loaded as ILoaded;
}

function importsOf(module: Type): ModuleEntry[] {
	return Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) ?? [];
}

function controllersOf(entry: ModuleEntry): Type[] {
	const module = typeof entry === 'function' ? entry : entry.module;
	const dynamic = typeof entry === 'function' ? [] : (entry.controllers ?? []);
	const own: Type[] = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) ?? [];
	return [...own, ...dynamic, ...importsOf(module).flatMap(controllersOf)];
}

const names = (classes: unknown[]) => (classes as Array<{ name: string }>).map(({ name }) => name);

describe('RemindersPlugin', () => {
	it('owns the two tables and their migration, and adds no route', () => {
		const { RemindersPlugin } = load(false).plugins;

		expect(names(getEntitiesFromPlugins([RemindersPlugin]))).toEqual(['Reminder', 'RecognitionEntry']);
		expect(names(getMigrationsFromPlugins([RemindersPlugin]))).toEqual([
			'CreateReminderAndRecognitionTables1791000032130'
		]);
		expect(controllersOf(RemindersPlugin)).toEqual([]);
	});

	it('consumes the sweep queue where a queue root exists, and sweeps on a timer of its own where none does', () => {
		const withRoot = load(true);
		const without = load(false);
		const providersOf = ({ modules }: ILoaded) =>
			names(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, modules.RemindersModule));

		expect(names(importsOf(withRoot.plugins.RemindersPlugin))).toEqual([
			'RemindersModule',
			'RemindersMaintenanceModule'
		]);
		expect(providersOf(withRoot)).not.toContain('RemindersTimer');
		expect(names(importsOf(without.plugins.RemindersPlugin))).toEqual(['RemindersModule']);
		expect(providersOf(without)).toContain('RemindersTimer');
	});

	it('resolves with what every installation provides', async () => {
		const { modules, workers, DataSource } = load(false);
		@Global()
		@Module({ providers: [{ provide: DataSource, useValue: {} }], exports: [DataSource] })
		class DatabaseModule {}

		const app = await Test.createTestingModule({ imports: [DatabaseModule, modules.RemindersModule] }).compile();

		expect(app.get(workers.RemindersTimer, { strict: false })).toBeInstanceOf(workers.RemindersTimer);
		await app.close();
	});
});

describe('RemindersSchedulePlugin', () => {
	it('hosts the schedule in the worker where a queue root exists, and no table or migration', () => {
		const { RemindersSchedulePlugin } = load(true).plugins;

		expect(names(importsOf(RemindersSchedulePlugin))).toEqual(['RemindersScheduleModule']);
		expect(getEntitiesFromPlugins([RemindersSchedulePlugin])).toEqual([]);
		expect(getMigrationsFromPlugins([RemindersSchedulePlugin])).toEqual([]);
	});

	it('hosts nothing without a queue root', () => {
		expect(importsOf(load(false).plugins.RemindersSchedulePlugin)).toEqual([]);
	});
});

describe('RemindersTimer', () => {
	it('sweeps every minute, never twice at once, and again after a failure', async () => {
		jest.useFakeTimers();
		const { RemindersTimer } = load(false).workers;
		let finish: () => void = () => undefined;
		const sweep = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		const timer = new RemindersTimer({ sweep } as never);
		jest.spyOn((timer as unknown as { logger: { warn(): void } }).logger, 'warn').mockImplementation(
			() => undefined
		);
		try {
			timer.onApplicationBootstrap();
			await jest.advanceTimersByTimeAsync(120_000);
			expect(sweep).toHaveBeenCalledTimes(1);

			finish();
			sweep.mockRejectedValueOnce(new Error('The database is away.'));
			await jest.advanceTimersByTimeAsync(60_000);
			await jest.advanceTimersByTimeAsync(60_000);
			expect(sweep).toHaveBeenCalledTimes(3);

			timer.onModuleDestroy();
			finish();
			await jest.advanceTimersByTimeAsync(120_000);
			expect(sweep).toHaveBeenCalledTimes(3);
		} finally {
			timer.onModuleDestroy();
			jest.useRealTimers();
		}
	});
});
