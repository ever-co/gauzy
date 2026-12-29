/**
 * The setup routes over HTTP, with the platform's guards and pipes, the plugin's services and a SQLite file behind
 * them: who may do what, what the feature toggle hides, and what a request may say.
 */
import '../testing/both-orms';

// The core barrel boots the whole application graph; the routes get the parts of it they use.
jest.mock('@gauzy/core', () => jest.requireActual('../testing/performance-core-stand-in').serviceCore());

import 'reflect-metadata';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ClsServiceManager } from 'nestjs-cls';
import * as request from 'supertest';
import { PerformanceErrorCode, PerformanceSetupRemovalEnum, RolesEnum } from '@gauzy/contracts';
import { FeatureService, MultiORMEnum, RequestContext, RolePermissionService } from '@gauzy/core';
import { PerformanceScopeService } from '../performance-scope.service';
import { ACME, countRows } from '../testing/performance-database';
import { ICaller, PerformanceServices, userOf } from '../testing/performance-services';
import { FocusAreaService } from './focus-area.service';
import { PerformanceFirstEnableService } from './performance-first-enable.service';
import { PerformanceSetupController } from './performance-setup.controller';
import { RatingCriterionService } from './rating-criterion.service';
import { RatingScaleService } from './rating-scale.service';

const MEMBER: ICaller = { role: RolesEnum.EMPLOYEE, permissions: ['PERFORMANCE_SELF_SERVICE'] };
const EDITOR: ICaller = { role: RolesEnum.MANAGER, permissions: ['PERFORMANCE_SETTINGS_EDIT'] };
const ID = '7c000000-0000-4000-8000-000000000001';
const POINTS = [
	{ value: 1, label: 'Low' },
	{ value: 2, label: 'Mid' },
	{ value: 3, label: 'High' }
];

const READS = ['focus-areas', 'criteria', 'scales'].flatMap((path) => [
	['get', `/performance/${path}`] as const,
	['get', `/performance/${path}/${ID}`] as const
]);
const WRITES = ['focus-areas', 'criteria', 'scales'].flatMap((path) => [
	['post', `/performance/${path}`] as const,
	['put', `/performance/${path}/${ID}`] as const,
	['delete', `/performance/${path}/${ID}`] as const
]);

describe('the setup routes', () => {
	let services: PerformanceServices;
	let app: INestApplication;
	let caller: ICaller;
	const isFeatureEnabled = jest.fn();
	const isFeatureEnabledIn = jest.fn();

	beforeAll(async () => {
		services = await PerformanceServices.open();
	}, 120_000);

	beforeEach(async () => {
		await services.startOn(MultiORMEnum.TypeORM);
		caller = EDITOR;
		isFeatureEnabled.mockReset().mockResolvedValue(true);
		isFeatureEnabledIn.mockReset().mockResolvedValue(true);
		// What the guards have to say about a refused request is not this spec's.
		jest.spyOn(console, 'log').mockImplementation(() => undefined);

		const features = { isFeatureEnabled, isFeatureEnabledIn };
		const checkRolePermission = async (_tenantId: string, _roleId: string, asked: string[]) =>
			asked.some((permission) => caller.permissions?.includes(permission));
		const module = await Test.createTestingModule({
			controllers: [PerformanceSetupController],
			providers: [
				{ provide: CACHE_MANAGER, useValue: { get: async () => undefined, set: async () => undefined } },
				{ provide: RolePermissionService, useValue: { checkRolePermission } },
				{ provide: FeatureService, useValue: features },
				{
					provide: PerformanceScopeService,
					useValue: new PerformanceScopeService(services.dataSource, features as never)
				},
				{ provide: PerformanceFirstEnableService, useValue: services.firstEnable() },
				{ provide: FocusAreaService, useValue: services.focusAreas },
				{ provide: RatingCriterionService, useValue: services.criteria },
				{ provide: RatingScaleService, useValue: services.scales }
			]
		}).compile();
		app = module.createNestApplication({ logger: false });
		RequestContext.setClsService(ClsServiceManager.getClsService());
		app.use((req: { user: unknown }, _res: unknown, next: () => void) => {
			req.user = userOf(caller);
			RequestContext.runWithRequest(req as never, next);
		});
		await app.init();
	});

	afterEach(async () => {
		await app.close();
		jest.restoreAllMocks();
	});

	afterAll(async () => {
		await services?.close();
	});

	type Method = 'get' | 'post' | 'put' | 'delete';

	/** Sends a request of the caller, with the header every page of the platform sends. */
	const send = (method: Method, path: string, body?: object) => {
		const sent = request(app.getHttpServer())[method](path).set('tenant-id', ACME.tenantId);
		return body ? sent.send(body) : sent;
	};

	it.each([...READS, ...WRITES])(
		'answer 404 to %s %s while the feature is off, and write nothing',
		async (method, path) => {
			isFeatureEnabled.mockResolvedValue(false);

			const response = await send(method, path, { name: 'Quality', points: POINTS, tenantId: ACME.tenantId });

			expect(response.status).toBe(404);
			expect(await countRows(services.dataSource, 'focus_area')).toBe(0);
		}
	);

	it.each(WRITES)('answer 403 to %s %s without the permission to edit the settings', async (method, path) => {
		caller = MEMBER;

		const response = await send(method, path, { name: 'Quality', points: POINTS, tenantId: ACME.tenantId });

		expect(response.status).toBe(403);
		expect(await countRows(services.dataSource, 'focus_area')).toBe(0);
	});

	it('let any member read the setup, which the first request adds', async () => {
		caller = MEMBER;

		const focusAreas = await send('get', '/performance/focus-areas');
		const criteria = await send('get', '/performance/criteria?isActive=true');
		const inactive = await send('get', '/performance/criteria?isActive=false');
		const scales = await send('get', '/performance/scales');

		expect(focusAreas.status).toBe(200);
		expect(focusAreas.body.total).toBe(3);
		expect(focusAreas.body.items.map((area) => area.name)).toEqual(['Collaboration', 'Delivery', 'Quality']);
		expect(criteria.body.total).toBe(6);
		expect(inactive.body).toEqual({ items: [], total: 0 });
		expect(scales.body.items).toEqual([expect.objectContaining({ name: 'Five points', isDefault: true })]);

		const scale = await send('get', `/performance/scales/${scales.body.items[0].id}`);
		expect(scale.status).toBe(200);
		expect(scale.body.bands).toHaveLength(5);
	});

	it('create, change and delete a focus area', async () => {
		const created = await send('post', '/performance/focus-areas', {
			name: '  Safety ',
			description: '  ',
			tenantId: ACME.tenantId,
			deletedAt: '2026-01-01'
		});
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({ name: 'Safety', description: null, isActive: true });
		const path = `/performance/focus-areas/${created.body.id}`;

		const changed = await send('put', path, { isActive: false, tenantId: ACME.tenantId });
		expect(changed.status).toBe(202);
		expect(changed.body).toMatchObject({ name: 'Safety', isActive: false });

		const removed = await send('delete', path);
		expect(removed.status).toBe(202);
		expect(removed.body.outcome).toBe(PerformanceSetupRemovalEnum.DELETED);
		expect((await send('get', path)).status).toBe(404);
	});

	it('deactivate what the starter template uses, and say so', async () => {
		const [scales, criteria] = [
			await send('get', '/performance/scales'),
			await send('get', '/performance/criteria')
		];

		const removed = await send('delete', `/performance/criteria/${criteria.body.items[0].id}`);
		const refused = await send('delete', `/performance/scales/${scales.body.items[0].id}`);

		expect(removed.status).toBe(202);
		expect(removed.body.outcome).toBe(PerformanceSetupRemovalEnum.DEACTIVATED);
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe(PerformanceErrorCode.DEFAULT_SCALE_REQUIRED);
	});

	it('hold the records of the organization a request names, when the caller may reach it', async () => {
		const organizationId = ACME.sisterOrganizationId;
		const body = { name: 'Safety', organizationId, tenantId: ACME.tenantId };
		caller = { ...EDITOR, role: RolesEnum.ADMIN };

		const created = await send('post', '/performance/focus-areas', body);

		expect(created.status).toBe(201);
		expect(created.body.organizationId).toBe(organizationId);
		expect((await send('get', `/performance/focus-areas/${created.body.id}`)).status).toBe(404);
		const named = `/performance/focus-areas/${created.body.id}?organizationId=${organizationId}`;
		expect((await send('get', named)).status).toBe(200);
	});

	it.each([
		['focus-areas', {}, 'no name'],
		['focus-areas', { name: ' ' }, 'an empty name'],
		['focus-areas', { name: 'x'.repeat(121) }, 'a name that is too long'],
		['focus-areas', { name: 'Safety', isActive: null }, 'an activity that is neither yes nor no'],
		['focus-areas', { name: 'Safety', organizationId: 'acme' }, 'an organization that is no id'],
		['criteria', { name: 'Results', kind: 'OTHER' }, 'an unknown kind'],
		['criteria', { name: 'Results', examples: [{ point: 1 }] }, 'an example without a text'],
		['criteria', { name: 'Results', examples: [{ point: 1.5, text: 'So so' }] }, 'an example for half a point'],
		['criteria', { name: 'Results', examples: [[]] }, 'a list in place of an example'],
		['scales', { name: 'Three' }, 'no points'],
		['scales', { name: 'Two', points: POINTS.slice(0, 2) }, 'two points'],
		['scales', { name: 'Three', points: [...POINTS.slice(0, 2), { value: 3 }] }, 'a point without a label'],
		['scales', { name: 'Three', points: [[], ...POINTS.slice(1)] }, 'a list in place of a point'],
		['scales', { name: 'Three', points: POINTS, bands: null }, 'bands that are none'],
		['scales', { name: 'Three', points: POINTS, bands: [[], [], []] }, 'lists in place of bands'],
		[
			'scales',
			{ name: 'Three', points: POINTS, bands: [{ min: 1, max: 'x', point: 1 }] },
			'a band without a score'
		],
		['scales', { name: 'Three', points: POINTS, isDefault: 'yes' }, 'a default that is neither yes nor no']
	])('answer 400 to a new record of %s with %j: %s', async (path, body, _fault) => {
		const response = await send('post', `/performance/${path}`, { ...body, tenantId: ACME.tenantId });

		expect(response.status).toBe(400);
	});

	it.each([
		['focus-areas', { name: null }],
		['criteria', { kind: null }],
		['scales', { points: null }],
		['scales', { isDefault: null }]
	])('answer 400 to a change of %s to %j', async (path, body) => {
		const { body: listed } = await send('get', `/performance/${path}`);

		const response = await send('put', `/performance/${path}/${listed.items[0].id}`, {
			...body,
			tenantId: ACME.tenantId
		});

		expect(response.status).toBe(400);
	});

	it('refuse an id that is none, and a filter that is neither yes nor no', async () => {
		expect((await send('get', '/performance/scales/first')).status).toBe(406);
		expect((await send('get', '/performance/scales?isActive=maybe')).status).toBe(400);
	});
});
