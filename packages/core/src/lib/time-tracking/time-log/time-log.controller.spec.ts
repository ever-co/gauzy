/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller.
 *
 * `dashboard.entity.ts` applies `@IsEmployeeBelongsToOrganization()` at class-definition time, and
 * that decorator's module reaches the entity graph again through the employee repository. Importing
 * the subject first enters the cycle from the wrong end: the decorator module is still initializing
 * when `dashboard.entity.ts` applies it, so it resolves to `undefined` and the whole suite fails to
 * LOAD with `IsEmployeeBelongsToOrganization is not a function`. Loading the entity barrel first
 * lets that module finish before anything applies it. The API does not hit this because Nest
 * bootstraps the entity graph before the service layer.
 */
import '../../core/entities/internal';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../core/context';
import { FeatureService } from '../../feature/feature.service';
import { IdempotencyInterceptor } from '../../idempotency/idempotency.interceptor';
import { OrganizationProjectService } from '../../organization-project/organization-project.service';
import { RolePermissionService } from '../../role-permission/role-permission.service';
import { EmployeeTrackedDataGuard, OrganizationPermissionGuard } from '../../shared/guards';
import { OrganizationBelongsToUserConstraint } from '../../shared/validators/constraints/organization-belongs-to-user.constraint';
import { TimeLogController } from './time-log.controller';
import { TimeLogProjectMismatchService } from './time-log-project-mismatch.service';
import { TimeLogService } from './time-log.service';
describe('TimeLog Controller', () => {
	let controller: TimeLogController;
	beforeEach(async () => {
		const module: TestingModule = await Test.createTestingModule({
			controllers: [TimeLogController]
		})
			/**
			 * The original scaffold listed the subject with NO dependencies provided, so this suite
			 * could never have passed even once it loaded — it would have died on
			 * `Nest can't resolve dependencies`. Automocking every token keeps the suite honest
			 * about what it actually checks: that the class is constructible and its wiring holds.
			 */
			.useMocker(() => ({}))
			.compile();
		controller = module.get<TimeLogController>(TimeLogController);
	});
	it('should be defined', () => {
		expect(controller).toBeDefined();
	});
});

/**
 * The two routes about time filed under another project than its task's, over HTTP: the real permission and feature
 * guards, the real validation and the real idempotency interceptor decide each request before the service is asked, and
 * the real interceptor withholds the projects the caller may not see. The organization's policy guards have their own
 * specs; here they answer yes or no.
 */
describe("TimeLog Controller, time filed under another project than its task's", () => {
	const TENANT = '11111111-1111-4111-8111-111111111111';
	const ORGANIZATION = '22222222-2222-4222-8222-222222222222';
	const ENTRY = '77777777-7777-4777-8777-777777777777';
	const REPORT = '/timesheet/time-log/report/project-mismatch';
	const REFILE = '/timesheet/time-log/refile-to-task-project';
	const PERIOD = {
		organizationId: ORGANIZATION,
		startDate: '2026-11-01T00:00:00.000Z',
		endDate: '2026-12-01T00:00:00.000Z'
	};

	let app: NestExpressApplication;
	let granted: PermissionsEnum[];
	let controlsOn: boolean;
	let organizationAllowsChanges: boolean;
	let organizationShowsTrackedData: boolean;
	/** The projects the caller may not see, with their names. */
	const hiddenProjects = new Map<string, string>();
	const page = { items: [], nextCursor: null };
	const service = { findMismatches: jest.fn(), refileToTaskProject: jest.fn() };
	const timeLogs = { findOneByIdString: jest.fn() };

	/** Entry ids, each its own. */
	const entries = (count: number) =>
		Array.from({ length: count }, (_value, index) => `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`);
	const report = (query: Record<string, unknown> = PERIOD) =>
		request(app.getHttpServer()).get(REPORT).set('Tenant-Id', TENANT).query(query);
	const refile = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
		request(app.getHttpServer())
			.post(REFILE)
			.set({ 'Tenant-Id': TENANT, ...headers })
			.send({ organizationId: ORGANIZATION, ...body });

	/** The idempotency keys, in memory, as the platform's store answers them. */
	const keyStore = () => {
		const rows = new Map<string, any>();
		return {
			claim: async (input: any) => {
				const known = rows.get(`${input.scope}:${input.key}`);
				if (known && known.requestHash !== input.requestHash) {
					return { outcome: 'REUSED_KEY', record: known };
				}
				if (known) {
					const response = { status: known.responseStatus, body: known.responseBody };
					return { outcome: 'REPLAYED', record: known, response };
				}
				const record = { ...input, id: `key-${rows.size + 1}` };
				rows.set(`${input.scope}:${input.key}`, record);
				return { outcome: 'CLAIMED', record };
			},
			complete: async (id: string, completion: any) => {
				Object.assign([...rows.values()].find((row) => row.id === id) ?? {}, completion);
			},
			fail: async () => undefined
		};
	};

	beforeAll(async () => {
		const module: TestingModule = await Test.createTestingModule({
			controllers: [TimeLogController],
			providers: [
				{ provide: TimeLogProjectMismatchService, useValue: service },
				{ provide: TimeLogService, useValue: timeLogs },
				{ provide: OrganizationProjectService, useValue: { hiddenProjects: async () => hiddenProjects } },
				{ provide: CACHE_MANAGER, useValue: { get: async () => undefined, set: async () => undefined } },
				{
					provide: RolePermissionService,
					useValue: {
						checkRolePermission: async (
							_tenantId: string,
							_roleId: string,
							permissions: PermissionsEnum[]
						) => permissions.some((permission) => granted.includes(permission))
					}
				},
				{
					provide: FeatureService,
					useValue: {
						isFeatureEnabled: async (flag: FeatureEnum) =>
							controlsOn && flag === FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS
					}
				}
			]
		})
			.useMocker(() => ({}))
			.overrideGuard(OrganizationPermissionGuard)
			.useValue({ canActivate: () => organizationAllowsChanges })
			.overrideGuard(EmployeeTrackedDataGuard)
			.useValue({ canActivate: () => organizationShowsTrackedData })
			.compile();
		app = module.createNestApplication<NestExpressApplication>({ logger: false });
		app.useGlobalInterceptors(new IdempotencyInterceptor(keyStore() as never, new Reflector()));
		await app.init();
	});

	beforeEach(() => {
		granted = [PermissionsEnum.TIME_TRACKER, PermissionsEnum.ALLOW_MODIFY_TIME];
		controlsOn = true;
		organizationAllowsChanges = true;
		organizationShowsTrackedData = true;
		hiddenProjects.clear();
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user', tenantId: TENANT } as never);
		// The caller's membership of the organization is a lookup of its own, with its own spec
		jest.spyOn(OrganizationBelongsToUserConstraint.prototype, 'validate').mockResolvedValue(true);
		service.findMismatches.mockResolvedValue(page);
		service.refileToTaskProject.mockImplementation(async ({ timeLogIds, preview }) => ({
			preview: preview !== false,
			refiled: timeLogIds.length,
			skipped: 0,
			items: []
		}));
	});

	afterEach(() => {
		jest.restoreAllMocks();
		jest.clearAllMocks();
	});

	afterAll(async () => {
		await app?.close();
	});

	it('answers the report on its own route, not as an entry named "report"', async () => {
		const answer = await report({ ...PERIOD, cursor: 'abc', tenantId: TENANT, other: 'dropped' }).expect(200);

		expect(answer.body).toEqual(page);
		const [query] = service.findMismatches.mock.calls[0];
		expect(query).toMatchObject({ ...PERIOD, cursor: 'abc' });
		expect(query).not.toHaveProperty('other');
		expect(timeLogs.findOneByIdString).not.toHaveBeenCalled();
	});

	it('withholds the name of a project the caller may not see, from the report and from the refile', async () => {
		hiddenProjects.set('secret', 'Secret project');
		const project = { id: 'secret', name: 'Secret project' };
		const task = { id: 'task', title: 'Draw the icon', project };
		service.findMismatches.mockResolvedValue({ items: [{ id: ENTRY, project, task }], nextCursor: null });
		service.refileToTaskProject.mockResolvedValue({ items: [{ timeLogId: ENTRY, project, task }] });
		const withheld = { id: 'secret', projectHidden: true };

		const listed = await report().expect(200);
		expect(listed.body.items).toEqual([{ id: ENTRY, project: withheld, task: { ...task, project: withheld } }]);
		const refiled = await refile({ timeLogIds: [ENTRY] }).expect(201);
		expect(refiled.body.items).toEqual([
			{ timeLogId: ENTRY, project: withheld, task: { ...task, project: withheld } }
		]);
	});

	it('answers 404 on both routes while the time tracking controls are off, and asks the service nothing', async () => {
		controlsOn = false;

		await report().expect(404);
		await refile({ timeLogIds: [ENTRY], preview: false }).expect(404);

		expect(service.findMismatches).not.toHaveBeenCalled();
		expect(service.refileToTaskProject).not.toHaveBeenCalled();
	});

	it("gives the report to who may track time, unless the organization keeps members' time from them", async () => {
		granted = [PermissionsEnum.ALLOW_MODIFY_TIME];
		await report().expect(403);

		granted = [PermissionsEnum.TIME_TRACKER];
		organizationShowsTrackedData = false;
		await report().expect(403);
		expect(service.findMismatches).not.toHaveBeenCalled();

		organizationShowsTrackedData = true;
		await report().expect(200);
	});

	it('refiles only for who may modify time, where the organization allows it', async () => {
		granted = [PermissionsEnum.TIME_TRACKER, PermissionsEnum.ALLOW_MANUAL_TIME];
		await refile({ timeLogIds: [ENTRY], preview: false }).expect(403);

		granted = [PermissionsEnum.ALLOW_MODIFY_TIME];
		organizationAllowsChanges = false;
		await refile({ timeLogIds: [ENTRY], preview: false }).expect(403);
		expect(service.refileToTaskProject).not.toHaveBeenCalled();

		organizationAllowsChanges = true;
		await refile({ timeLogIds: [ENTRY], preview: false }).expect(201);
		expect(service.refileToTaskProject.mock.calls[0][0]).toMatchObject({
			organizationId: ORGANIZATION,
			timeLogIds: [ENTRY],
			preview: false
		});
	});

	it('refuses a report without its period or with one that ends before it starts', async () => {
		await report({ organizationId: ORGANIZATION }).expect(400);
		await report({ ...PERIOD, startDate: PERIOD.endDate, endDate: PERIOD.startDate }).expect(400);
		await report({ startDate: PERIOD.startDate, endDate: PERIOD.endDate }).expect(400);
		expect(service.findMismatches).not.toHaveBeenCalled();
	});

	it('refuses 1,001 entries, none, one that is not an id, and a preview that is not true or false', async () => {
		await refile({ timeLogIds: entries(1001) }).expect(400);
		await refile({ timeLogIds: [] }).expect(400);
		await refile({ timeLogIds: ['entry'] }).expect(400);
		await refile({ timeLogIds: [ENTRY], preview: 'false' }).expect(400);
		await refile({ organizationId: undefined, timeLogIds: [ENTRY] }).expect(400);
		expect(service.refileToTaskProject).not.toHaveBeenCalled();

		await refile({ timeLogIds: entries(1000) }).expect(201);
	});

	it('answers a repeated idempotency key as the first time, without refiling again', async () => {
		const key = { 'Idempotency-Key': 'refile-november-0001' };
		const body = { timeLogIds: entries(3), preview: false };

		const first = await refile(body, key).expect(201);
		const second = await refile(body, key).expect(201);

		expect(first.body).toMatchObject({ preview: false, refiled: 3 });
		expect(second.body).toEqual(first.body);
		expect(service.refileToTaskProject).toHaveBeenCalledTimes(1);
		// Without a key each request is its own
		await refile(body).expect(201);
		expect(service.refileToTaskProject).toHaveBeenCalledTimes(2);
	});

	it("does not answer a caller with another one's result under the same idempotency key", async () => {
		const key = { 'Idempotency-Key': 'refile-november-0002' };
		const body = { timeLogIds: entries(3), preview: false };
		await refile(body, key).expect(201);

		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'other', tenantId: TENANT } as never);
		const refused = await refile(body, key).expect(409);

		expect(refused.body).not.toHaveProperty('items');
		expect(service.refileToTaskProject).toHaveBeenCalledTimes(1);
	});
});
