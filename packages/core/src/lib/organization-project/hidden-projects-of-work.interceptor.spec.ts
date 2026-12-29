// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { CallHandler, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { lastValueFrom, of } from 'rxjs';
import { DataSource, Table } from 'typeorm';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { coreEntities } from '../core/entities';
import { Employee, OrganizationProject } from '../core/entities/internal';
import { RequestContext } from '../core/context';
import { HiddenProjectsOfWorkInterceptor } from './hidden-projects-of-work.interceptor';
import { OrganizationProjectModule } from './organization-project.module';
import { OrganizationProjectService } from './organization-project.service';

const TIMEOUT = 5 * 60 * 1000;
const id = (suffix: string): ID => `5d000000-0000-4000-8000-0000000000${suffix}`;
const TENANT = id('a1');
const ORGANIZATION = id('a2');
const MARIE = id('b1');
const PAUL = id('b2');
const PRIVATE_PROJECT = id('c1');
const PUBLIC_PROJECT = id('c2');
const MODULE = id('d1');
const TASK = id('e1');

/** The projects an employee is read with, as a caller who is on none of the private ones receives them. SQLite. */
describe('HiddenProjectsOfWorkInterceptor', () => {
	let dataSource: DataSource;
	let interceptor: HiddenProjectsOfWorkInterceptor;
	let hiddenProjects: jest.SpyInstance;
	let granted: PermissionsEnum[];
	let callerEmployeeId: ID;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables these reads join exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const { driver } = dataSource;
		const queryRunner = dataSource.createQueryRunner();
		const tables = [
			'Organization',
			'Employee',
			'OrganizationProject',
			'OrganizationProjectEmployee',
			'OrganizationProjectModule',
			'OrganizationProjectModuleEmployee',
			'Task',
			'ImageAsset'
		];
		for (const name of tables) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), driver));
		}
		const assignees = dataSource
			.getMetadata('Task')
			.relations.find(({ propertyName }) => propertyName === 'members');
		await queryRunner.createTable(Table.create(assignees.junctionEntityMetadata, driver));

		const insert = (name: string, rows: object[]) => dataSource.getRepository(name).insert(rows);
		const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
		await insert('Organization', [
			{ id: ORGANIZATION, tenantId: TENANT, name: 'Own', currency: 'EUR', enforcePrivateProjects: true }
		]);
		await insert('Employee', [
			{ id: MARIE, ...scope, userId: id('f1') },
			{ id: PAUL, ...scope, userId: id('f2') }
		]);
		await insert('OrganizationProject', [
			{ id: PRIVATE_PROJECT, ...scope, name: 'Client redesign', public: false },
			{ id: PUBLIC_PROJECT, ...scope, name: 'Website', public: true }
		]);
		await insert('OrganizationProjectEmployee', [
			{ id: id('01'), ...scope, employeeId: PAUL, organizationProjectId: PRIVATE_PROJECT },
			{ id: id('02'), ...scope, employeeId: PAUL, organizationProjectId: PUBLIC_PROJECT }
		]);
		await insert('OrganizationProjectModule', [
			{ id: MODULE, ...scope, name: 'Checkout', status: 'backlog', projectId: PRIVATE_PROJECT }
		]);
		await insert('OrganizationProjectModuleEmployee', [
			{ id: id('03'), ...scope, employeeId: PAUL, organizationProjectModuleId: MODULE }
		]);
		await insert('Task', [{ id: TASK, ...scope, title: 'Draw the basket', projectId: PRIVATE_PROJECT }]);
		await dataSource.createQueryBuilder().relation('Task', 'members').of(TASK).add(PAUL);
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	beforeEach(async () => {
		granted = [];
		callerEmployeeId = MARIE;
		const service: OrganizationProjectService = Object.create(OrganizationProjectService.prototype);
		Object.assign(service, { typeOrmRepository: dataSource.getRepository(OrganizationProject) });
		hiddenProjects = jest.spyOn(service, 'hiddenProjects');
		const application = await Test.createTestingModule({
			providers: [HiddenProjectsOfWorkInterceptor, { provide: OrganizationProjectService, useValue: service }]
		}).compile();
		interceptor = application.get(HiddenProjectsOfWorkInterceptor);

		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockImplementation(() => callerEmployeeId);
		jest.spyOn(RequestContext, 'currentUser').mockImplementation(() => ({ employeeId: callerEmployeeId }) as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
	});

	afterEach(() => jest.restoreAllMocks());

	const RELATIONS = ['projects.organizationProject', 'tasks.project', 'modules.organizationProjectModule.project'];

	/** Paul as the read loads him, with everything he works on. */
	async function paulWithWork(): Promise<Employee> {
		return await dataSource.getRepository(Employee).findOne({
			where: { id: PAUL },
			relations: {
				projects: { organizationProject: true },
				tasks: { project: true },
				modules: { organizationProjectModule: { project: true } }
			} as never
		});
	}

	async function intercept(answer: unknown, relations: string[], select?: object): Promise<any> {
		return await interceptQuery(answer, { relations, ...(select && { select }) });
	}

	async function interceptQuery(answer: unknown, query: object): Promise<any> {
		const request = { method: 'GET', query, body: {} };
		const context = {
			getType: () => 'http',
			getHandler: () => intercept,
			getClass: () => OrganizationProjectService,
			switchToHttp: () => ({ getRequest: () => request })
		};
		const next: CallHandler = { handle: () => of(answer) };
		return await lastValueFrom(interceptor.intercept(context as unknown as ExecutionContext, next));
	}

	/** The project of each assignment, the task and the module of Paul, reached as a member of a team. */
	async function answeredProjects() {
		const team = { members: [{ employee: await paulWithWork() }] };
		const { items } = await intercept({ items: [team], total: 1 }, RELATIONS);
		const { projects, tasks, modules } = items[0].members[0].employee;
		const assigned = projects.map(({ organizationProject }) => organizationProject);
		return {
			private: assigned.find((project) => project.id === PRIVATE_PROJECT),
			public: assigned.find((project) => project.id === PUBLIC_PROJECT),
			ofTask: tasks[0].project,
			ofModule: modules[0].organizationProjectModule.project,
			task: tasks[0]
		};
	}

	it('is registered for every route of the application', () => {
		const providers = Reflect.getMetadata('providers', OrganizationProjectModule);

		expect(providers).toContainEqual({ provide: APP_INTERCEPTOR, useClass: HiddenProjectsOfWorkInterceptor });
	});

	it('answers a private project of a colleague as its id and the marker, however their work leads to it', async () => {
		const withheld = { id: PRIVATE_PROJECT, projectHidden: true };

		const answered = await answeredProjects();

		expect(answered.private).toEqual(withheld);
		expect(answered.ofTask).toEqual(withheld);
		expect(answered.ofModule).toEqual(withheld);
	});

	it('does not answer the name of a project to a request that leaves its id out', async () => {
		const select = { id: true, projects: { id: true, organizationProject: { name: true } } };
		const paul = await dataSource.getRepository(Employee).findOne({
			where: { id: PAUL },
			select,
			relations: { projects: { organizationProject: true } }
		} as never);
		expect(JSON.stringify(paul)).toContain('Client redesign');

		const answer = await intercept(paul, ['projects.organizationProject'], select);

		expect(answer.projects).toHaveLength(2);
		expect(JSON.stringify(answer)).not.toContain('Client redesign');
	});

	it.each([
		['an assignment', { projects: { organizationProject: { name: 'Client X' } } }],
		['a task', { tasks: { project: { budget: '1000' } } }],
		['a module', { modules: { organizationProjectModule: { project: { members: { employeeId: PAUL } } } } }]
	])('refuses a filter by what a project holds, reached by %s', async (_label, where) => {
		await expect(interceptQuery([], { where })).rejects.toThrow(ForbiddenException);
	});

	it('answers a filter by the id of a project', async () => {
		const where = { projects: { organizationProject: { id: PRIVATE_PROJECT } } };

		await expect(interceptQuery([], { where })).resolves.toEqual([]);
	});

	it('keeps the assignments, the tasks and the other projects', async () => {
		const answered = await answeredProjects();

		expect(answered.public).toMatchObject({ id: PUBLIC_PROJECT, name: 'Website' });
		expect(answered.task).toMatchObject({ id: TASK, title: 'Draw the basket' });
	});

	it.each([
		['is on the project', [], PAUL],
		['may see every private project', [PermissionsEnum.ACCESS_PRIVATE_PROJECTS], MARIE]
	])('answers the project whole to a caller who %s', async (_caller, permissions, employeeId) => {
		granted = permissions;
		callerEmployeeId = employeeId;

		const answered = await answeredProjects();

		expect(answered.private).toMatchObject({ name: 'Client redesign' });
		expect(answered.ofTask).toMatchObject({ name: 'Client redesign' });
		expect(answered.ofModule).toMatchObject({ name: 'Client redesign' });
	});

	it.each([[['projects']], [['tasks', 'modules']], [['project']], [['project.tasks']]])(
		'leaves the answer of a request for %j as it is, and reads no hidden project',
		async (relations) => {
			const answer = { project: { id: PRIVATE_PROJECT, name: 'Client redesign' } };

			expect(await intercept(answer, relations)).toBe(answer);
			expect(hiddenProjects).not.toHaveBeenCalled();
		}
	);
});
