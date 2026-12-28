import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { OrganizationContact, OrganizationVendor, Warehouse } from '../../core/entities/internal';
import { RequestContext } from '../../core/context';
import {
	EntityClass,
	withStubTypeOrmRepositories
} from '../../core/testing/registered-repositories/registered-repositories.fixtures';
import { ImportRecordFindOrFailCommand } from '../import-record';
import { ImportService } from '../import/import.service';
import { IRepositoryModel, RepositoriesService } from './repositories.service';

const TENANT = 'tenant-of-the-importer';

/** The rows of the importer's archive written so far: `<entity>:<id in the archive>` and the id each row got. */
const IMPORTED: Readonly<Record<string, string>> = {
	'Warehouse:central': 'central-here',
	'Warehouse:road': 'road-here',
	'OrganizationContact:northwind': 'northwind-here',
	'OrganizationVendor:contoso': 'contoso-here'
};

/**
 * The references of the stock location tree are plain columns, so no relation tells the import that they hold the id of
 * another row. An archive states them as it likes, and an unmapped one would be written as stated: the id of a row that
 * was renumbered on the way in, or of another tenant's location, customer or supplier.
 */
describe('RepositoriesService: the references of a stock location', () => {
	let graph: IRepositoryModel[];

	const locations = () => graph.find((item) => item.repository.metadata.target === Warehouse);

	beforeEach(async () => {
		const bare = Object.create(RepositoriesService.prototype) as RepositoriesService;
		bare.dynamicEntitiesClassMap = [];
		const service = withStubTypeOrmRepositories(bare, (entity, tableName) => ({
			metadata: { target: entity, tableName }
		}));
		await (service as unknown as { registerCoreRepositories(): Promise<void> }).registerCoreRepositories();
		// The graph of a table needs live TypeORM metadata: here each table has one relation, to its logo.
		const logo = { column: 'logoId', repository: { metadata: { tableName: 'ImageAsset' } } };
		jest.spyOn(service as any, 'getRepositoryRelationsGraph').mockImplementation(async (repository: any) => ({
			repository,
			foreignKeys: [logo],
			isCheckRelation: true
		}));
		graph = await service.buildRepositoriesRelationsGraph();
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	});

	afterEach(() => jest.restoreAllMocks());

	/** The row as the import would write it, with the import records of the importer's tenant. */
	const mapped = async (row: Record<string, string>) => {
		const service = Object.assign(Object.create(ImportService.prototype), {
			repositoriesService: { baseEntityRelationFields: [] },
			commandBus: {
				execute: async ({ input }: ImportRecordFindOrFailCommand) => {
					const destinationId =
						input.tenantId === TENANT ? IMPORTED[`${input.entityType}:${input.sourceId}`] : undefined;
					return destinationId ? { success: true, record: { destinationId } } : { success: false };
				}
			}
		}) as ImportService;
		return service.mapRelationFields(locations(), { ...row });
	};

	it('writes the ids the rows of the same archive got', async () => {
		expect(
			await mapped({
				name: 'Shelf',
				parentId: 'central',
				inTransitWarehouseId: 'road',
				ownerContactId: 'northwind'
			})
		).toEqual({
			name: 'Shelf',
			parentId: 'central-here',
			inTransitWarehouseId: 'road-here',
			ownerContactId: 'northwind-here'
		});
		expect(await mapped({ ownerVendorId: 'contoso' })).toEqual({ ownerVendorId: 'contoso-here' });
	});

	it('drops the id of a row the importer did not import, such as the location of another tenant', async () => {
		const row = await mapped({
			parentId: 'location-of-another-tenant',
			inTransitWarehouseId: 'location-of-another-tenant',
			ownerContactId: 'customer-of-another-tenant',
			ownerVendorId: 'supplier-of-another-tenant'
		});

		expect(Object.values(row).filter(Boolean)).toEqual([]);
	});

	it('keeps the references the entity declares as relations, and adds none to another table', () => {
		expect(locations()?.foreignKeys?.map(({ column }) => column)).toEqual([
			'logoId',
			'parentId',
			'inTransitWarehouseId',
			'ownerContactId',
			'ownerVendorId'
		]);
		const others = graph.filter((item) => item !== locations());
		expect(others.length).toBeGreaterThan(0);
		expect(others.every((item) => item.foreignKeys?.length === 1)).toBe(true);
	});

	it('names columns the entity maps, and imports customers and suppliers before the locations', () => {
		const columns = getMetadataArgsStorage()
			.columns.filter(({ target }) => target === Warehouse)
			.map(({ propertyName }) => propertyName);
		for (const { column } of (locations()?.foreignKeys ?? []).slice(1)) {
			expect(columns).toContain(column);
		}

		const order = graph.map((item) => item.repository.metadata.target as EntityClass);
		expect(order.indexOf(OrganizationContact)).toBeGreaterThanOrEqual(0);
		expect(order.indexOf(OrganizationVendor)).toBeGreaterThanOrEqual(0);
		expect(order.indexOf(OrganizationContact)).toBeLessThan(order.indexOf(Warehouse));
		expect(order.indexOf(OrganizationVendor)).toBeLessThan(order.indexOf(Warehouse));
	});
});
