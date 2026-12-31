// Must stay first: loads the entity graph before the services pull an entity.
import '../entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema } from 'typeorm';
import { ApprovalPolicyTypesStringEnum, BaseEntityEnum } from '@gauzy/contracts';
import { BroadcastService } from '../../broadcast/broadcast.service';
import { CommentService } from '../../comment/comment.service';
import { EmployeeNotificationService } from '../../employee-notification/employee-notification.service';
import { EmployeeSettingService } from '../../employee-setting/employee-setting.service';
import { EntitySubscriptionService } from '../../entity-subscription/entity-subscription.service';
import { FavoriteService } from '../../favorite/favorite.service';
import { MentionService } from '../../mention/mention.service';
import { ReactionService } from '../../reaction/reaction.service';
import { RequestApprovalService } from '../../request-approval/request-approval.service';
import { ResourceLinkService } from '../../resource-link/resource-link.service';
import { RequestContext } from '../context';
import { CrudService } from './crud.service';
import { TenantAwareCrudService } from './tenant-aware-crud.service';

/**
 * A comment, a favorite, a mention and their like point at a record by its type and its id. No relation declares the
 * pair, so the check of the CRUD base does not see it: each service asks `assertEntityReferenceNotForeign` instead.
 *
 * The records are real rows of an in-memory SQLite database. The write of the CRUD base is a double: what is asked is
 * whether it is reached.
 */

const TENANT_A = 'e7e00000-0000-4000-8000-00000000000a';
const TENANT_B = 'e7e00000-0000-4000-8000-00000000000b';
const EMPLOYEE = 'e7e00000-0000-4000-8000-0000000000e1';
const RECORD = 'e7e00000-0000-4000-8000-0000000000d1';

const ROW = {
	own: 'e7e00000-0000-4000-8000-0000000001a1',
	foreign: 'e7e00000-0000-4000-8000-0000000001b1',
	retiredForeign: 'e7e00000-0000-4000-8000-0000000001b2',
	ofNoTenant: 'e7e00000-0000-4000-8000-0000000001c1',
	missing: 'e7e00000-0000-4000-8000-0000000001ff'
};

const RECORDS = {
	Task: 'task',
	Comment: 'comment',
	TimeOffRequest: 'time_off_request',
	EquipmentSharing: 'equipment_sharing',
	PurchaseOrder: 'purchase_order',
	Order: 'order'
};

const recordSchema = ([name, tableName]: [string, string]) =>
	new EntitySchema<any>({
		name,
		tableName,
		columns: {
			id: { primary: true, type: 'varchar' },
			tenantId: { type: 'varchar', nullable: true },
			deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
		}
	});

interface IWrite {
	write: string;
	run: (id: string) => Promise<unknown>;
}

describe('writes that point at a record by its type and its id', () => {
	let dataSource: DataSource;
	const stored = jest.fn();
	const task = BaseEntityEnum.Task;

	const serviceOf = <T extends object>(type: { prototype: T }, members: object = {}): any => {
		const repository = { manager: dataSource.manager };
		const properties = {
			_typeOrmRepository: repository,
			typeOrmRepository: repository,
			typeOrmCommentRepository: repository,
			typeOrmReactionRepository: repository,
			typeOrmMentionRepository: repository,
			typeOrmFavoriteRepository: repository,
			typeOrmResourceLinkRepository: repository,
			typeOrmBroadcastRepository: repository,
			typeOrmEntitySubscriptionRepository: repository,
			typeOrmEmployeeNotificationRepository: repository,
			typeOrmRequestApprovalRepository: repository,
			_eventBus: { publish: () => undefined },
			_employeeService: { findOneByIdString: async (id: string) => ({ id }) },
			employeeService: { findOneByIdString: async (id: string) => ({ id }) },
			_activityLogService: { logActivity: () => undefined },
			_employeeNotificationService: { publishNotificationEvent: () => undefined },
			...members
		};
		const descriptors = Object.fromEntries(
			Object.entries(properties).map(([name, value]) => [name, { value, writable: true, configurable: true }])
		);
		return Object.create(type.prototype, descriptors);
	};

	/** The row a change is made to: about a task of the caller's tenant, unless the case says otherwise. */
	const heldRow = (held: object = {}) => ({
		id: RECORD,
		employeeId: EMPLOYEE,
		entity: task,
		entityId: ROW.own,
		...held
	});

	const comments = () =>
		serviceOf(CommentService, {
			_parentAccess: { assertCanonical: () => undefined, assertMay: async () => null },
			assertReplyStaysInThread: async () => undefined,
			callerEmployeeId: () => EMPLOYEE
		});
	const reactions = () =>
		serviceOf(ReactionService, {
			findOneOrFailByWhereOptions: async () => ({ success: true, record: null }),
			announce: async () => undefined
		});
	const mentions = (held?: object) =>
		serviceOf(MentionService, {
			assertCallerMayChange: async () => undefined,
			readToCheckAuthor: async () => heldRow(held)
		});
	const favorites = (held?: object) =>
		serviceOf(FavoriteService, {
			findOneByWhereOptions: async () => null,
			findOneByIdString: async () => heldRow(held)
		});
	const links = (held?: object) =>
		serviceOf(ResourceLinkService, {
			readToCheckAuthor: async () => heldRow(held),
			assertCallerMayChangeLink: () => undefined
		});
	const broadcasts = () => serviceOf(BroadcastService, { notifyAudience: async () => undefined });
	const settings = (held?: object) =>
		serviceOf(EmployeeSettingService, {
			findOneByOptions: async () => null,
			findOneByIdString: async () => heldRow(held)
		});
	const subscriptions = (held?: object) =>
		serviceOf(EntitySubscriptionService, {
			findOneByOptions: async () => null,
			assertCallerMayChange: async () => undefined,
			readToCheckAuthor: async () => heldRow(held)
		});
	const notifications = (held?: object) =>
		serviceOf(EmployeeNotificationService, {
			create: async (row: object) => stored(row),
			findOneByIdString: async () => heldRow(held),
			publishStateChange: async () => undefined,
			// An edit counts whether the row is the notice of a private message. The held one is about a task.
			typeOrmRepository: { manager: dataSource.manager, count: async () => 0 },
			mikroOrmRepository: { count: async () => 0 }
		});

	const CREATES: IWrite[] = [
		{
			write: 'CommentService.create',
			run: (entityId) => comments().create({ entity: task, entityId, comment: 'Hi' })
		},
		{
			write: 'ReactionService.create',
			run: (entityId) => reactions().create({ entity: task, entityId, emoji: '+1' })
		},
		{ write: 'MentionService.create', run: (entityId) => mentions().create({ entity: task, entityId }) },
		{
			write: 'MentionService.create, the parent record',
			run: (parentEntityId) =>
				mentions().create({
					entity: BaseEntityEnum.Comment,
					entityId: ROW.own,
					parentEntityType: task,
					parentEntityId
				})
		},
		{ write: 'FavoriteService.create', run: (entityId) => favorites().create({ entity: task, entityId }) },
		{
			write: 'ResourceLinkService.create',
			run: (entityId) => links().create({ entity: task, entityId, url: 'https://example.com' })
		},
		{ write: 'BroadcastService.create', run: (entityId) => broadcasts().create({ entity: task, entityId }) },
		{ write: 'EmployeeSettingService.create', run: (entityId) => settings().create({ entity: task, entityId }) },
		{
			write: 'EntitySubscriptionService.create',
			run: (entityId) => subscriptions().create({ entity: task, entityId })
		},
		{
			write: 'EmployeeNotificationService.createForCaller',
			run: (entityId) => notifications().createForCaller({ entity: task, entityId })
		}
	];

	const approvedDocuments = [
		ApprovalPolicyTypesStringEnum.TIME_OFF,
		ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING,
		ApprovalPolicyTypesStringEnum.PURCHASE_ORDER,
		ApprovalPolicyTypesStringEnum.SALES_ORDER
	];
	const APPROVALS: IWrite[] = approvedDocuments.map((requestType) => ({
		write: `RequestApprovalService.createRequestApproval, ${requestType}`,
		run: (requestId) =>
			serviceOf(RequestApprovalService).createRequestApproval({ name: 'Request', requestType, requestId })
	}));

	const CHANGES = [
		{ service: 'MentionService', changed: mentions },
		{ service: 'FavoriteService', changed: favorites },
		{ service: 'ResourceLinkService', changed: links },
		{ service: 'EmployeeSettingService', changed: settings },
		{ service: 'EntitySubscriptionService', changed: subscriptions },
		{ service: 'EmployeeNotificationService', changed: notifications }
	];
	const UPDATES: IWrite[] = CHANGES.flatMap(({ service, changed }) => [
		{
			write: `${service}.update, stating the pair`,
			run: (entityId) => changed().update(RECORD, { entity: task, entityId })
		},
		{
			write: `${service}.update, stating the id only`,
			run: (entityId) => changed().update(RECORD, { entityId })
		},
		{
			write: `${service}.update, stating the type only`,
			run: (entityId) => changed({ entity: 'Unknown', entityId }).update(RECORD, { entity: task })
		}
	]);

	const WRITES: IWrite[] = [
		...CREATES,
		...APPROVALS,
		...UPDATES,
		{
			write: 'MentionService.update, the parent record',
			run: (parentEntityId) => mentions({ parentEntityType: task }).update(RECORD, { parentEntityId })
		},
		{
			write: 'EmployeeNotificationService.update, the comment',
			run: (commentId) => notifications().update(RECORD, { commentId })
		}
	];

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: Object.entries(RECORDS).map(recordSchema),
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();

		for (const name of Object.keys(RECORDS)) {
			await dataSource.getRepository(name).insert([
				{ id: ROW.own, tenantId: TENANT_A },
				{ id: ROW.foreign, tenantId: TENANT_B },
				{ id: ROW.retiredForeign, tenantId: TENANT_B, deletedAt: new Date() },
				{ id: ROW.ofNoTenant, tenantId: null }
			]);
		}
	});

	beforeEach(() => {
		stored.mockReset();
		stored.mockImplementation(async (row: object) => ({ id: RECORD, ...row }));
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_A);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(null);
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(EMPLOYEE);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(EMPLOYEE);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: EMPLOYEE, employeeId: EMPLOYEE } as any);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);

		for (const base of [CrudService.prototype, TenantAwareCrudService.prototype] as any[]) {
			jest.spyOn(base, 'create').mockImplementation(async (row: unknown) => stored(row));
			jest.spyOn(base, 'save').mockImplementation(async (row: unknown) => stored(row));
			jest.spyOn(base, 'update').mockImplementation(async (_id: unknown, patch: unknown) => stored(patch));
		}
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	describe.each(WRITES)('$write', ({ run }) => {
		it.each(['foreign', 'retiredForeign'] as const)(
			'is refused when the record is another tenant’s (%s), and stores nothing',
			async (row) => {
				await expect(run(ROW[row])).rejects.toBeInstanceOf(ForbiddenException);
				expect(stored).not.toHaveBeenCalled();
			}
		);

		it.each(['own', 'ofNoTenant', 'missing'] as const)('is stored when the record is %s', async (row) => {
			await run(ROW[row]);
			expect(stored).toHaveBeenCalled();
		});

		it('is stored when no tenant is calling, as a job writes it', async () => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(null);
			await run(ROW.foreign);
			expect(stored).toHaveBeenCalled();
		});
	});

	describe.each(CHANGES)('$service.update of a row that already points at another tenant', ({ changed }) => {
		it('is stored when the change states neither the type nor the id', async () => {
			await changed({ entityId: ROW.foreign }).update(RECORD, { isActive: false });
			expect(stored).toHaveBeenCalled();
		});
	});

	it('leaves a record type the installation does not hold as it was stored before', async () => {
		await favorites().create({ entity: 'Proposal', entityId: ROW.foreign });
		expect(stored).toHaveBeenCalled();
	});
});
