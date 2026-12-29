import '../core/entities/internal';

jest.mock('@gauzy/config', () => ({ ...jest.requireActual('@gauzy/config'), isMySQL: jest.fn() }));

import { Brackets } from 'typeorm';
import { isMySQL } from '@gauzy/config';
import { RequestContext } from '../core/context/request-context';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMEnum } from '../core/utils';
import { EquipmentSharingService } from './equipment-sharing.service';
import { asTenantUser, createCrossTenantFixture } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';

/**
 * `GET /equipment-sharing/organization/:id` joined the approval requests with `uuid(x) = uuid(y)` on MySQL as
 * on PostgreSQL. MySQL's UUID() takes no argument, so the endpoint always failed there; its scope conditions
 * were double-quoted too.
 */
describe('EquipmentSharingService.findEquipmentSharingsByOrganizationId on MySQL', () => {
	const { tenantA } = createCrossTenantFixture();

	let restore: () => void;

	beforeEach(() => {
		({ restore } = asTenantUser(tenantA));
		jest.mocked(isMySQL).mockReturnValue(true);
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	it('joins the approval requests and scopes the query with MySQL syntax', async () => {
		let query: Record<string, any> = { alias: 'equipment_sharing' };
		for (const method of ['leftJoinAndSelect', 'innerJoinAndSelect', 'where']) {
			query[method] = jest.fn().mockReturnValue(query);
		}
		query.getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
		const service = new EquipmentSharingService(
			{
				metadata: { tableName: 'equipment_sharing' },
				createQueryBuilder: jest.fn().mockReturnValue(query)
			} as any,
			{} as any,
			{} as any,
			{ dbConnectionOptions: { type: 'mysql' } } as any
		);

		await service.findEquipmentSharingsByOrganizationId(tenantA.organizationId);

		const approvalJoin = query.leftJoinAndSelect.mock.calls.find(([table]) => table === 'request_approval');
		expect(approvalJoin[2]).toBe('`equipment_sharing`.`id` = `requestApproval`.`requestId`');

		const scope = { andWhere: jest.fn() };
		(query.where.mock.calls[0][0] as Brackets).whereFactory(scope as any);
		expect(scope.andWhere.mock.calls).toEqual([
			['`equipment_sharing`.`tenantId` = :tenantId', { tenantId: tenantA.tenantId }],
			['`equipment_sharing`.`organizationId` = :organizationId', { organizationId: tenantA.organizationId }],
			[
				'(`equipment_sharing`.`organizationId` = :boundaryOrganizationId OR `equipment_sharing`.`organizationId` IS NULL)',
				{ boundaryOrganizationId: expect.anything() }
			]
		]);
	});
});

describe('EquipmentSharingService.findEquipmentSharingsByOrganizationId for another organization of the workspace', () => {
	const { tenantA } = createCrossTenantFixture();
	const OTHER_ORGANIZATION = '7a000000-0000-4000-8000-0000000000b2';

	let restore: () => void;
	let isAdmin: boolean;
	let findAndCount: jest.Mock;
	let conditions: jest.Mock;
	let service: EquipmentSharingService;

	beforeEach(() => {
		({ restore } = asTenantUser(tenantA));
		isAdmin = false;
		jest.spyOn(RequestContext, 'hasRoles').mockImplementation(() => isAdmin);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(tenantA.organizationId);
		jest.mocked(isMySQL).mockReturnValue(false);

		findAndCount = jest.fn(async () => [[], 0]);
		conditions = jest.fn();
		const query: Record<string, any> = { alias: 'equipment_sharing' };
		query.leftJoinAndSelect = query.innerJoinAndSelect = jest.fn(() => query);
		query.where = jest.fn((brackets: Brackets) => {
			brackets.whereFactory({ andWhere: conditions } as any);
			return query;
		});
		query.getManyAndCount = jest.fn(async () => [[], 0]);
		service = new EquipmentSharingService(
			{ metadata: { tableName: 'equipment_sharing' }, createQueryBuilder: () => query } as any,
			{ findAndCount } as any,
			{} as any,
			{ dbConnectionOptions: { type: 'postgres' } } as any
		);
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	const useOrm = (ormType: MultiORMEnum) =>
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(ormType);

	it('adds the organization of the caller on TypeORM', async () => {
		useOrm(MultiORMEnum.TypeORM);

		await service.findEquipmentSharingsByOrganizationId(OTHER_ORGANIZATION);

		expect(conditions).toHaveBeenCalledWith(expect.stringContaining(':boundaryOrganizationId'), {
			boundaryOrganizationId: tenantA.organizationId
		});
	});

	it('adds the organization of the caller on MikroORM', async () => {
		useOrm(MultiORMEnum.MikroORM);

		await service.findEquipmentSharingsByOrganizationId(OTHER_ORGANIZATION);

		const [where] = findAndCount.mock.calls[0];
		expect(where).toEqual({
			tenantId: tenantA.tenantId,
			organizationId: OTHER_ORGANIZATION,
			$and: [{ $or: [{ organizationId: tenantA.organizationId }, { organizationId: null }] }]
		});
	});

	it('leaves every organization to an admin', async () => {
		isAdmin = true;

		useOrm(MultiORMEnum.TypeORM);
		await service.findEquipmentSharingsByOrganizationId(OTHER_ORGANIZATION);
		useOrm(MultiORMEnum.MikroORM);
		await service.findEquipmentSharingsByOrganizationId(OTHER_ORGANIZATION);

		expect(conditions).toHaveBeenCalledTimes(2);
		expect(findAndCount.mock.calls[0][0]).toEqual({
			tenantId: tenantA.tenantId,
			organizationId: OTHER_ORGANIZATION
		});
	});
});
