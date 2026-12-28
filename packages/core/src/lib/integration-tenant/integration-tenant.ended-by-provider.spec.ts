// Must stay first: loads the entity graph before the service pulls an entity.
import '../core/entities/internal';

import { DataSource, EntitySchema } from 'typeorm';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud';
import { MultiORMEnum } from '../core/utils';
import { IntegrationTenantService } from './integration-tenant.service';

const TENANT_A = 'd2000000-0000-4000-8000-00000000000a';
const TENANT_B = 'd2000000-0000-4000-8000-00000000000b';
const ENDED = 'd2000000-0000-4000-8000-0000000000c1';
const KEPT = 'd2000000-0000-4000-8000-0000000000c2';

const IntegrationTenantSchema = new EntitySchema<any>({
	name: 'IntegrationTenant',
	tableName: 'integration_tenant',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' }
	}
});

const IntegrationSettingSchema = new EntitySchema<any>({
	name: 'IntegrationSetting',
	tableName: 'integration_setting',
	columns: {
		id: { primary: true, type: 'varchar', generated: 'uuid' },
		settingsName: { type: 'varchar' },
		integrationId: { type: 'varchar' }
	},
	relations: {
		integration: {
			type: 'many-to-one',
			target: 'IntegrationTenant',
			joinColumn: { name: 'integrationId' },
			onDelete: 'CASCADE'
		}
	}
});

/** A provider reports through a webhook that the customer removed the connection: nobody is signed in. */
describe('IntegrationTenantService.deleteEndedByProvider', () => {
	let dataSource: DataSource;
	let service: IntegrationTenantService;

	beforeEach(async () => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [IntegrationTenantSchema, IntegrationSettingSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		await dataSource.getRepository('IntegrationTenant').insert([
			{ id: ENDED, tenantId: TENANT_A },
			{ id: KEPT, tenantId: TENANT_A }
		]);
		await dataSource.getRepository('IntegrationSetting').insert([
			{ settingsName: 'installation_id', integrationId: ENDED },
			{ settingsName: 'installation_id', integrationId: KEPT }
		]);
		service = new IntegrationTenantService(dataSource.getRepository('IntegrationTenant') as any, {} as any);
	});

	afterEach(async () => {
		await dataSource.destroy();
		jest.restoreAllMocks();
	});

	const stored = async () => {
		const connections = await dataSource.getRepository('IntegrationTenant').find();
		const settings = await dataSource.getRepository('IntegrationSetting').find();
		return {
			connections: connections.map(({ id }) => id).sort(),
			settingsOf: settings.map(({ integrationId }) => integrationId).sort()
		};
	};

	it('deletes the connection and its settings, and no other', async () => {
		await service.deleteEndedByProvider(ENDED, TENANT_A);

		expect(await stored()).toEqual({ connections: [KEPT], settingsOf: [KEPT] });
	});

	it('leaves a connection of another tenant', async () => {
		await service.deleteEndedByProvider(ENDED, TENANT_B);

		expect(await stored()).toEqual({ connections: [ENDED, KEPT], settingsOf: [ENDED, KEPT] });
	});

	it('is needed because the delete of a signed-in user finds nothing without one', async () => {
		await expect(service.delete(ENDED)).rejects.toThrow('The record was not found');
	});
});
