/**
 * `/api/reminders` over HTTP, with the platform's own feature guard: every route answers 404 while
 * `FEATURE_AUTOMATIONS` is off for the tenant, and the reminders other features schedule are sent all the same.
 */
const mockCaller = {
	tenantId: null as string | null,
	organizationId: null as string | null,
	userId: null as string | null,
	permissions: [] as string[]
};

jest.mock('@gauzy/core', () => {
	// The kernel's entity graph loads first: entering it through the guard leaves the guard undefined where the graph
	// reaches the resolvers that apply it.
	jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
	class SignedInGuard {
		canActivate() {
			return true;
		}
	}
	return {
		...jest.requireActual('./testing/reminder-core-double').reminderCoreDouble(mockCaller),
		...jest.requireActual('@gauzy/core/src/lib/shared/guards/feature-flag.guard'),
		...jest.requireActual('@gauzy/core/src/lib/shared/decorators/permissions.decorator'),
		...jest.requireActual('@gauzy/core/src/lib/shared/pipes/use-validation.pipe'),
		...jest.requireActual('@gauzy/core/src/lib/shared/pipes/uuid-validation.pipe'),
		FeatureService: jest.requireActual('@gauzy/core/src/lib/feature/feature.service').FeatureService,
		TenantPermissionGuard: SignedInGuard,
		PermissionGuard: SignedInGuard
	};
});

import { INestApplication, Type } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import * as core from '@gauzy/core';
import { TaskAutomationRuleService } from '../services/task-automation-rule.service';
import { ReminderDeliveryService } from './reminder-delivery.service';
import { ReminderPeople } from './reminder-people';
import { ReminderRecords } from './reminder-records';
import { ReminderController } from './reminder.controller';
import { ReminderService } from './reminder.service';
import {
	addOrganization,
	addPerson,
	DispatcherDouble,
	IPersonFixture,
	ReminderDatabase
} from './testing/reminder-database';

const { FeatureService } = core as unknown as { FeatureService: Type };

const UNKNOWN_ID = '5b2f0c1e-7a34-4b0f-9a51-3f1f0a7a1c11';
const ROUTES: Array<['get' | 'post' | 'patch' | 'delete', string]> = [
	['get', '/api/reminders'],
	['get', `/api/reminders/${UNKNOWN_ID}`],
	['post', '/api/reminders'],
	['patch', `/api/reminders/${UNKNOWN_ID}`],
	['delete', `/api/reminders/${UNKNOWN_ID}`]
];

// The kernel's entity graph is loaded from source, which takes longer than a test's default five seconds.
jest.setTimeout(180_000);

describe('/api/reminders', () => {
	const database = new ReminderDatabase();
	const features = { isFeatureEnabled: jest.fn(async () => true) };
	const dispatcher = new DispatcherDouble();
	let dataSource: DataSource;
	let app: INestApplication;
	let ada: IPersonFixture;

	const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
		request(app.getHttpServer())[method](path);
	const inAnHour = () => new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000).toISOString();

	beforeEach(async () => {
		dataSource = await database.create();
		ada = await addPerson(dataSource, await addOrganization(dataSource));
		Object.assign(mockCaller, {
			tenantId: ada.tenantId,
			organizationId: ada.organizationId,
			userId: ada.userId,
			permissions: []
		});
		const moduleRef = await Test.createTestingModule({
			controllers: [ReminderController],
			providers: [
				ReminderPeople,
				ReminderRecords,
				ReminderService,
				ReminderDeliveryService,
				TaskAutomationRuleService,
				{ provide: DataSource, useValue: dataSource },
				{ provide: core.NotificationDispatcher, useValue: dispatcher },
				{ provide: FeatureService, useValue: features },
				{ provide: CACHE_MANAGER, useValue: { get: async () => undefined, set: async () => undefined } }
			]
		}).compile();
		app = moduleRef.createNestApplication({ logger: false });
		app.setGlobalPrefix('api');
		await app.init();
	});

	afterEach(async () => {
		features.isFeatureEnabled.mockImplementation(async () => true);
		await app.close();
		await database.closeAll();
	});

	afterAll(() => database.remove());

	it.each(ROUTES)('answers %s %s with 404 while the feature is off', async (method, path) => {
		features.isFeatureEnabled.mockImplementation(async () => false);

		const response = await call(method, path).send({ remindAt: inAnHour(), title: 'Call the bank' });

		expect(response.status).toBe(404);
		expect(response.body.message).toBe(`Cannot ${method.toUpperCase()} ${path}`);
		expect(features.isFeatureEnabled).toHaveBeenLastCalledWith('FEATURE_AUTOMATIONS');
		expect(await dataSource.query(`SELECT * FROM "reminder"`)).toEqual([]);
	});

	it("schedules and sends another feature's reminder while the feature is off", async () => {
		features.isFeatureEnabled.mockImplementation(async () => false);
		await app.get(ReminderService).schedule({
			recipient: { employeeId: ada.employeeId },
			remindAt: new Date(),
			title: 'Renew the contract',
			category: 'reminder',
			sourceKey: 'contract:1:renewal'
		});

		await app.get(ReminderDeliveryService).sweep();

		expect(dispatcher.filed.map(({ title }) => title)).toEqual(['Renew the contract']);
		expect((await call('get', '/api/reminders')).status).toBe(404);
	});

	it('sets, lists, changes and dismisses a reminder of the caller, never cached', async () => {
		const remindAt = inAnHour();
		const created = await call('post', '/api/reminders').send({ remindAt, title: '  Call the bank ' });
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({
			title: 'Call the bank',
			remindAt,
			status: 'PENDING',
			source: 'USER',
			recipientUserId: ada.userId
		});
		expect(created.body).not.toHaveProperty('sourceRemindAt');
		expect(created.body).not.toHaveProperty('timesSet');

		const listed = await call('get', '/api/reminders?status=PENDING&take=10');
		expect(listed.headers['cache-control']).toBe('no-store');
		expect(listed.body).toMatchObject({ total: 1, items: [{ id: created.body.id }] });

		const path = `/api/reminders/${created.body.id}`;
		const changed = await call('patch', path).send({ title: 'Call them' });
		expect(changed.body).toMatchObject({ title: 'Call them', remindAt });

		expect((await call('delete', path)).body.status).toBe('DISMISSED');
		expect((await call('get', path)).body.status).toBe('DISMISSED');
		expect((await call('get', '/api/reminders?status=PENDING')).body).toEqual({ items: [], total: 0 });
	});

	it('answers a reminder of a colleague, another organization or another tenant as not found, and leaves it', async () => {
		const { body: set } = await call('post', '/api/reminders').send({
			remindAt: inAnHour(),
			title: 'Call the bank'
		});
		const path = `/api/reminders/${set.id}`;
		const bob = await addPerson(dataSource, ada);
		const elsewhere = await addOrganization(dataSource);
		const { tenantId, organizationId, userId } = ada;
		const signIn = (as: object = {}) => Object.assign(mockCaller, { tenantId, organizationId, userId, ...as });
		const others = [
			{ userId: bob.userId },
			{ organizationId: elsewhere.organizationId },
			{ tenantId: elsewhere.tenantId }
		];

		for (const other of others) {
			signIn(other);

			expect((await call('get', path)).status).toBe(404);
			expect((await call('patch', path).send({ title: 'Mine' })).status).toBe(404);
			expect((await call('patch', path).send({ remindAt: '2031-01-04T09:00:00Z' })).status).toBe(404);
			expect((await call('delete', path)).status).toBe(404);
			expect((await call('get', '/api/reminders')).body).toEqual({ items: [], total: 0 });
		}

		signIn();
		const { title, remindAt, status } = set;
		expect((await call('get', path)).body).toMatchObject({ title, remindAt, status });
	});

	it('sets a reminder as the caller, whoever the body names, and none for a colleague without a record', async () => {
		const bob = await addPerson(dataSource, ada);
		const reminder = { remindAt: inAnHour(), title: 'Call the bank' };

		const forged = await call('post', '/api/reminders').send({
			...reminder,
			ownerUserId: bob.userId,
			source: 'FEATURE'
		});
		const forBob = await call('post', '/api/reminders').send({ ...reminder, recipientUserId: bob.userId });

		expect(forged.body).toMatchObject({ ownerUserId: ada.userId, recipientUserId: ada.userId, source: 'USER' });
		expect(forBob.status).toBe(403);
		expect(await dataSource.query(`SELECT "id" FROM "reminder"`)).toEqual([{ id: forged.body.id }]);
	});

	it('refuses what it cannot store or read, and answers an unknown reminder as not found', async () => {
		const post = (body: object) => call('post', '/api/reminders').send(body);

		expect((await post({ remindAt: inAnHour() })).status).toBe(400);
		expect((await post({ remindAt: inAnHour(), title: '   ' })).status).toBe(400);
		expect((await post({ remindAt: 'tomorrow', title: 'Call' })).status).toBe(400);
		expect((await post({ remindAt: inAnHour(), title: 'x'.repeat(256) })).status).toBe(400);
		expect((await post({ remindAt: inAnHour(), title: 'Call', recordType: 'Task' })).status).toBe(400);
		expect((await call('get', '/api/reminders?take=1000')).status).toBe(400);
		expect((await call('get', '/api/reminders?status=LATER')).status).toBe(400);
		expect((await call('patch', `/api/reminders/${UNKNOWN_ID}`).send({ remindAt: null })).status).toBe(400);
		expect((await call('patch', `/api/reminders/${UNKNOWN_ID}`).send({ title: 'Mine' })).status).toBe(404);
		expect((await call('delete', `/api/reminders/${UNKNOWN_ID}`)).status).toBe(404);
	});

	it('takes a time with its zone, and refuses one that leaves the zone to the server', async () => {
		const set = await call('post', '/api/reminders').send({ remindAt: '2031-01-04T09:00:00+02:00', title: 'Call' });
		expect(set.body.remindAt).toBe('2031-01-04T07:00:00.000Z');
		const path = `/api/reminders/${set.body.id}`;

		for (const remindAt of ['2031-01-04T09:00:00', '2031-01-04T09:00', '2031-01-04']) {
			expect((await call('post', '/api/reminders').send({ remindAt, title: 'Call' })).status).toBe(400);
			expect((await call('patch', path).send({ remindAt })).status).toBe(400);
		}
		expect((await call('patch', path).send({ remindAt: '2031-01-05T09:00:00.000Z' })).body.remindAt).toBe(
			'2031-01-05T09:00:00.000Z'
		);
	});

	it('refuses an organization other than the one the request works in', async () => {
		const response = await call('get', `/api/reminders?organizationId=${UNKNOWN_ID}`);

		expect(response.status).toBe(403);
	});
});
