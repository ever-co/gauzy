// The dialect helpers read DB_TYPE once, when @gauzy/config loads.
jest.mock('@gauzy/config', () => {
	process.env.DB_TYPE = 'better-sqlite3';
	return jest.requireActual('@gauzy/config');
});

import '../core/entities/internal';

import { Controller, ForbiddenException, Get, NotFoundException, Param, Req } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { BroadcastController } from '../broadcast/broadcast.controller';
import { CandidateTechnologiesController } from '../candidate-technologies/candidate-technologies.controller';
import { ContactController } from '../contact/contact.controller';
import { RequestContext } from '../core/context';
import { CrudController } from '../core/crud';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMEnum } from '../core/utils';
import { DealController } from '../deal/deal.controller';
import { ManagedEmployeeService } from '../employee/managed-employee.service';
import { EmployeeSettingController } from '../employee-setting/employee-setting.controller';
import { EmployeeSetting } from '../employee-setting/employee-setting.entity';
import { EmployeeSettingService } from '../employee-setting/employee-setting.service';
import { EquipmentSharingController } from '../equipment-sharing/equipment-sharing.controller';
import { GoalTemplateController } from '../goal-template/goal-template.controller';
import { KeyResultController } from '../keyresult/keyresult.controller';
import { Permissions } from '../shared/decorators';
import { RecordReadRoutes } from './record-read-routes';
import { assertCallerMayShare } from './shared-entity.access';

const TENANT = 'a0000000-0000-4000-8000-000000000001';
const EMPLOYEE = 'e0000000-0000-4000-8000-000000000001';
const COLLEAGUE = 'e0000000-0000-4000-8000-000000000002';
const OWN_SETTING = 'd0000000-0000-4000-8000-000000000001';
const COLLEAGUE_SETTING = 'd0000000-0000-4000-8000-000000000002';

/** Booting the whole entity graph on SQLite takes a while. */
const ENTITY_GRAPH_TIMEOUT = 180_000;

describe('RecordReadRoutes', () => {
	let permissions: Set<PermissionsEnum>;

	/** A controller as the application holds it: the real class, its services replaced. */
	const controllerOf = (metatype: { prototype: object }, type: string, services: object = {}) => ({
		metatype,
		instance: Object.assign(Object.create(metatype.prototype), {
			crudService: {
				typeOrmRepository: { metadata: { name: type } },
				findOneByIdString: async (id: string) => ({ id })
			},
			...services
		})
	});
	const dealServices = { _dealService: { findOneByIdString: async (id: string) => ({ id }) } };
	const routesOf = (...controllers: object[]) =>
		new RecordReadRoutes({ getControllers: () => controllers } as unknown as DiscoveryService);

	beforeEach(() => {
		permissions = new Set();
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => permissions.has(permission));
		jest.spyOn(RequestContext, 'hasAnyPermission').mockImplementation((required) =>
			required.some((permission) => permissions.has(permission))
		);
	});

	afterEach(() => jest.restoreAllMocks());

	it('asks for the permission of the route, of its class, or for none, as the permission guard does', async () => {
		const routes = routesOf(
			controllerOf(EquipmentSharingController, 'EquipmentSharing'),
			controllerOf(DealController, 'Deal', dealServices),
			controllerOf(GoalTemplateController, 'GoalTemplate'),
			{ metatype: class {}, instance: {} },
			{ metatype: null, instance: undefined }
		);

		expect(await routes.mayOpen('EquipmentSharing', 'record-1')).toBe(false);
		expect(await routes.mayOpen('Deal', 'record-1')).toBe(false);
		expect(await routes.mayOpen('GoalTemplate', 'record-1')).toBe(true);
		expect(await routes.mayOpen('PayrollRun', 'record-1')).toBeUndefined();

		permissions.add(PermissionsEnum.ORG_EQUIPMENT_SHARING_VIEW);
		permissions.add(PermissionsEnum.VIEW_SALES_PIPELINES);
		expect(await routes.mayOpen('EquipmentSharing', 'record-1')).toBe(true);
		expect(await routes.mayOpen('Deal', 'record-1')).toBe(true);
	});

	it('is a no for a record the page refuses or does not find, and no answer when the read itself fails', async () => {
		const failingWith = (error: Error) => {
			const findOneByIdString = async () => {
				throw error;
			};
			const crudService = { typeOrmRepository: { metadata: { name: 'GoalTemplate' } }, findOneByIdString };
			return routesOf(controllerOf(GoalTemplateController, 'GoalTemplate', { crudService }));
		};

		expect(await failingWith(new NotFoundException()).mayOpen('GoalTemplate', 'record-1')).toBe(false);
		expect(await failingWith(new ForbiddenException()).mayOpen('GoalTemplate', 'record-1')).toBe(false);
		await expect(failingWith(new Error('no database')).mayOpen('GoalTemplate', 'record-1')).rejects.toThrow(
			'no database'
		);
	});

	it('asks the page of a broadcast, which decides on its audience', async () => {
		permissions.add(PermissionsEnum.BROADCAST_READ);
		const broadcastService = {
			findOneById: async (id: string) => {
				if (id !== 'to-everyone') {
					throw new ForbiddenException();
				}
				return { id };
			}
		};
		const routes = routesOf(controllerOf(BroadcastController, 'Broadcast', { broadcastService }));

		expect(await routes.mayOpen('Broadcast', 'to-everyone')).toBe(true);
		expect(await routes.mayOpen('Broadcast', 'to-another-team')).toBe(false);
	});

	it('opens a contact the way its page does, own address included', async () => {
		const contactService = { findReadableById: async (id: string) => (id === 'own-contact' ? { id } : null) };
		const routes = routesOf(controllerOf(ContactController, 'Contact', { contactService }));
		expect(await routes.mayOpen('Contact', 'own-contact')).toBe(false);

		permissions.add(PermissionsEnum.PROFILE_EDIT);
		expect(await routes.mayOpen('Contact', 'own-contact')).toBe(true);
		expect(await routes.mayOpen('Contact', 'hidden-contact')).toBe(false);
	});

	it('asks for the role of a page that a role opens', async () => {
		const hasRoles = jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		const routes = routesOf(controllerOf(CandidateTechnologiesController, 'CandidateTechnologies'));

		expect(await routes.mayOpen('CandidateTechnologies', 'record-1')).toBe(false);
		hasRoles.mockReturnValue(true);
		expect(await routes.mayOpen('CandidateTechnologies', 'record-1')).toBe(true);
	});

	it('reads the record itself where the page answers with a list', async () => {
		const keyResultService = { findAll: async () => ({ items: [], total: 0 }) };
		const routes = routesOf(controllerOf(KeyResultController, 'KeyResult', { keyResultService }));

		expect(await routes.mayOpen('KeyResult', 'record-1')).toBe(true);
	});

	it('does not ask a page that takes the caller’s limits from the request', async () => {
		@Controller('payouts')
		class PayoutController extends CrudController<any> {
			@Get(':id')
			override async findById(@Req() _request: any, @Param('id') id: any): Promise<any> {
				return { id };
			}
		}

		expect(await routesOf(controllerOf(PayoutController, 'Payout')).mayOpen('Payout', 'record-1')).toBeUndefined();
	});

	it('lets a type two controllers open be opened through either', async () => {
		const gated = controllerOf(DealController, 'Shared', dealServices);
		const open = controllerOf(GoalTemplateController, 'Shared');

		expect(await routesOf(gated, open).mayOpen('Shared', 'record-1')).toBe(true);
		expect(await routesOf(gated, gated).mayOpen('Shared', 'record-1')).toBe(false);
	});

	it('finds the controllers of a running application', async () => {
		@Controller('notes')
		class NoteController extends CrudController<any> {
			constructor() {
				super({
					typeOrmRepository: { metadata: { name: 'Note' } },
					findOneByIdString: async (id: string) => ({ id })
				} as any);
			}

			@Permissions(PermissionsEnum.ORG_TASK_VIEW)
			@Get(':id')
			override async findById(@Param('id') id: any): Promise<any> {
				return { id };
			}
		}
		const app = await Test.createTestingModule({
			imports: [DiscoveryModule],
			controllers: [NoteController],
			providers: [RecordReadRoutes]
		}).compile();
		const routes = app.get(RecordReadRoutes);

		expect(await routes.mayOpen('Note', 'record-1')).toBe(false);
		permissions.add(PermissionsEnum.ORG_TASK_VIEW);
		expect(await routes.mayOpen('Note', 'record-1')).toBe(true);
		await app.close();
	});

	describe('a type whose route asks for no permission and serves own rows only, on a real database', () => {
		let dataSource: DataSource;

		const share = (id: string) => {
			const service = new EmployeeSettingService(dataSource.getRepository(EmployeeSetting) as never, {} as never);
			const controller = new EmployeeSettingController(service, {} as never);
			return assertCallerMayShare(
				dataSource.getMetadata(EmployeeSetting),
				{ id, tenantId: TENANT },
				{ fields: ['id'] },
				dataSource,
				{} as ManagedEmployeeService,
				routesOf({ metatype: EmployeeSettingController, instance: controller })
			);
		};

		beforeAll(async () => {
			const { coreEntities } = require('../core/entities');
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: ':memory:',
				synchronize: true,
				entities: coreEntities,
				logging: false
			});
			await dataSource.initialize();
			await dataSource.query('PRAGMA foreign_keys = OFF');
			// The read joins the workspace and the employee of the setting.
			await dataSource.query(`INSERT INTO "tenant" ("id", "name") VALUES (?, 'Acme')`, [TENANT]);
			for (const [id, employeeId] of [
				[OWN_SETTING, EMPLOYEE],
				[COLLEAGUE_SETTING, COLLEAGUE]
			]) {
				await dataSource.query(`INSERT INTO "employee" ("id", "tenantId", "userId") VALUES (?, ?, ?)`, [
					employeeId,
					TENANT,
					employeeId
				]);
				await dataSource.query(
					`INSERT INTO "employee_setting" ("id", "tenantId", "employeeId", "data") VALUES (?, ?, ?, '{}')`,
					[id, TENANT, employeeId]
				);
			}
		}, ENTITY_GRAPH_TIMEOUT);

		afterAll(async () => {
			if (dataSource?.isInitialized) {
				await dataSource.destroy();
			}
		});

		beforeEach(() => {
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
			jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as never);
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ tenantId: TENANT } as never);
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(EMPLOYEE);
		});

		it('is shared by its owner', async () => {
			await expect(share(OWN_SETTING)).resolves.toBeUndefined();
		});

		it('is refused to a colleague', async () => {
			await expect(share(COLLEAGUE_SETTING)).rejects.toThrow(ForbiddenException);
		});

		it('is shared by who may work for every employee', async () => {
			permissions.add(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
			jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null);

			await expect(share(COLLEAGUE_SETTING)).resolves.toBeUndefined();
		});
	});
});
