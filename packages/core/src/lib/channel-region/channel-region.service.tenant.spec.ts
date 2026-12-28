// Loads the entity graph first, as the application does.
import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { DataSource, EntitySchema } from 'typeorm';
import { Channel } from '../channel/channel.entity';
import { RequestContext } from '../core/context/request-context';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMEnum } from '../core/utils';
import { ChannelRegion } from './channel-region.entity';
import { ChannelRegionService } from './channel-region.service';

/**
 * The region set of a channel is written through the transaction's manager, so the regions it names are held to the
 * caller's tenant before anything is written, as the regions published one by one are.
 *
 * The tables are real SQLite ones and the CRUD base is the real one.
 */
const SCOPE = { tenantId: 'tenant-1', organizationId: 'organization-1' };
const CHANNEL = 'channel-1';

const TenantSchema = new EntitySchema<any>({
	name: 'TenantSpecRow',
	tableName: 'tenant_spec_row',
	columns: { id: { primary: true, type: 'varchar' } }
});

const ChannelSchema = new EntitySchema<any>({
	name: 'Channel',
	target: Channel,
	tableName: 'channel',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' },
		defaultRegionId: { type: 'varchar', nullable: true }
	}
});

const RegionSchema = new EntitySchema<any>({
	name: 'RegionSpecRow',
	tableName: 'region_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar', nullable: true } }
});

const ChannelRegionSchema = new EntitySchema<any>({
	name: 'ChannelRegion',
	target: ChannelRegion,
	tableName: 'channel_region',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' },
		channelId: { type: 'varchar' },
		regionId: { type: 'varchar' },
		isDefault: { type: 'boolean', default: false },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
	},
	relations: {
		tenant: { type: 'many-to-one', target: 'TenantSpecRow', joinColumn: { name: 'tenantId' } },
		region: { type: 'many-to-one', target: 'RegionSpecRow', joinColumn: { name: 'regionId' } }
	}
});

describe('ChannelRegionService.replaceRegions: whose regions a set may name', () => {
	let dataSource: DataSource;
	let service: ChannelRegionService;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [TenantSchema, ChannelSchema, RegionSchema, ChannelRegionSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();
		await dataSource.getRepository('TenantSpecRow').insert({ id: SCOPE.tenantId });
		await dataSource.getRepository(Channel).insert({ id: CHANNEL, ...SCOPE } as any);
		await dataSource.getRepository('RegionSpecRow').insert([
			{ id: 'region-kept', tenantId: 'tenant-1' },
			{ id: 'region-new', tenantId: 'tenant-1' },
			{ id: 'region-shared', tenantId: null },
			{ id: 'region-foreign', tenantId: 'tenant-2' }
		]);
		await dataSource
			.getRepository(ChannelRegion)
			.insert({ id: 'membership-1', ...SCOPE, channelId: CHANNEL, regionId: 'region-kept' } as any);

		jest.spyOn(CrudService.prototype as any, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(SCOPE.tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(SCOPE.organizationId);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1', tenantId: SCOPE.tenantId } as any);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

		service = new ChannelRegionService(
			dataSource.getRepository(ChannelRegion) as any,
			{} as any,
			{} as any,
			dataSource.getRepository(Channel) as any
		);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource?.destroy();
	});

	const published = async () => {
		const rows = await dataSource.getRepository(ChannelRegion).find({ order: { regionId: 'ASC' } as any });
		return rows.map(({ regionId }) => regionId);
	};

	it('refuses a set that names a region of another tenant, and keeps the set as it was', async () => {
		const replaced = service.replaceRegions(CHANNEL, [{ regionId: 'region-new' }, { regionId: 'region-foreign' }]);

		await expect(replaced).rejects.toBeInstanceOf(ForbiddenException);
		expect(await published()).toEqual(['region-kept']);
	});

	it('still publishes the regions of the tenant, and one that belongs to no tenant', async () => {
		await service.replaceRegions(CHANNEL, [{ regionId: 'region-new' }, { regionId: 'region-shared' }]);

		expect(await published()).toEqual(['region-new', 'region-shared']);
	});

	it('still empties the set', async () => {
		await service.replaceRegions(CHANNEL, []);

		expect(await published()).toEqual([]);
	});
});
