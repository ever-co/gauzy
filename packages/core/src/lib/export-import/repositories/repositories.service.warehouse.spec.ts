import 'reflect-metadata';
import { getMetadataArgsStorage } from 'typeorm';
import { OrganizationContact, OrganizationVendor, Warehouse } from '../../core/entities/internal';
import { RequestContext } from '../../core/context';
import {
	EntityClass,
	withStubTypeOrmRepositories
} from '../../core/testing/registered-repositories/registered-repositories.fixtures';
import { ImportRecordFindOrFailCommand } from '../import-record';
import { ImportEntityFieldMapOrCreateCommand } from '../import/commands';
import { ImportService } from '../import/import.service';
import { IRepositoryModel, RepositoriesService } from './repositories.service';

const TENANT = 'tenant-of-the-importer';

/** The rows of the importer's archive written so far: `<table>:<id in the archive>` and the id each row got. */
const IMPORTED: Readonly<Record<string, string>> = {
	'warehouse:central': 'central-here',
	'warehouse:road': 'road-here',
	'OrganizationContact:northwind': 'northwind-here',
	'OrganizationVendor:contoso': 'contoso-here'
};

const PLAIN_REFERENCES = ['parentId', 'inTransitWarehouseId', 'ownerContactId', 'ownerVendorId'];

/** An entity a plugin contributes, whose foreign keys are read from its relations when the plugin is loaded. */
class PluginEntity {}

/** A repository as far as the import reads it. The table of an entity has the entity's name, except the locations'. */
function repositoryOf(entity: EntityClass | undefined, name: string) {
	return {
		metadata: {
			target: entity,
			tableName: entity === Warehouse ? 'warehouse' : name,
			columns: [] as unknown[],
			findColumnWithPropertyName: (column: string) => ({ propertyName: column })
		}
	};
}

/**
 * The references of the stock location tree are plain columns, so no relation tells the import that they hold the id of
 * another row. An archive states them as it likes, and an unmapped one would be written as stated: the id of a row that
 * was renumbered on the way in, or of another tenant's location, customer or supplier.
 */
describe('the import of a stock location', () => {
	let graph: IRepositoryModel[];

	const itemOf = (entity: EntityClass) => graph.find((item) => item.repository.metadata.target === entity);
	const columnsOf = (item: IRepositoryModel | undefined) => item?.foreignKeys?.map(({ column }) => column);

	beforeEach(async () => {
		// The graph of a table needs live TypeORM metadata: here each table has one relation, to its logo.
		const logo = { column: 'logoId', repository: repositoryOf(undefined, 'ImageAsset') };
		const graphOf = (repository: unknown) =>
			({ repository, foreignKeys: [logo], isCheckRelation: true }) as unknown as IRepositoryModel;

		const bare = Object.create(RepositoriesService.prototype) as RepositoriesService;
		bare.dynamicEntitiesClassMap = [graphOf(repositoryOf(PluginEntity, 'plugin_entity'))];
		const service = withStubTypeOrmRepositories(bare, repositoryOf) as unknown as {
			registerCoreRepositories(): Promise<void>;
			getRepositoryRelationsGraph(repository: unknown): Promise<IRepositoryModel>;
			buildRepositoriesRelationsGraph(): Promise<IRepositoryModel[]>;
		};
		await service.registerCoreRepositories();
		jest.spyOn(service, 'getRepositoryRelationsGraph').mockImplementation(async (repository) =>
			graphOf(repository)
		);
		graph = await service.buildRepositoriesRelationsGraph();
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(console, 'log').mockImplementation();
	});

	afterEach(() => jest.restoreAllMocks());

	/** The rows the import writes for one archive row of `entity`, with the import records of the importer's tenant. */
	const written = async (row: Record<string, string>, entity: EntityClass = Warehouse) => {
		const rows: Record<string, unknown>[] = [];
		const execute = async (command: unknown) => {
			if (command instanceof ImportEntityFieldMapOrCreateCommand) {
				rows.push(command.entity);
				return { id: 'written' };
			}
			if (command instanceof ImportRecordFindOrFailCommand) {
				const { tenantId, entityType, sourceId } = command.input;
				const destinationId = tenantId === TENANT ? IMPORTED[`${entityType}:${sourceId}`] : undefined;
				return destinationId ? { success: true, record: { destinationId } } : { success: false };
			}
			return undefined;
		};
		const service = Object.assign(Object.create(ImportService.prototype), {
			repositoriesService: { baseEntityRelationFields: [] },
			commandBus: { execute }
		}) as ImportService;
		await service.migrateImportEntityRecord(itemOf(entity) as IRepositoryModel, { id: 'shelf', ...row });
		return rows;
	};

	it('writes the ids the rows of the same archive got', async () => {
		expect(
			await written({ parentId: 'central', inTransitWarehouseId: 'road', ownerContactId: 'northwind' })
		).toEqual([
			{
				tenantId: TENANT,
				parentId: 'central-here',
				inTransitWarehouseId: 'road-here',
				ownerContactId: 'northwind-here',
				ownerVendorId: null
			}
		]);
	});

	it('drops the id of a row the importer did not import, such as the location of another tenant', async () => {
		const [row] = await written({
			parentId: 'location-of-another-tenant',
			inTransitWarehouseId: 'location-of-another-tenant',
			ownerContactId: 'customer-of-another-tenant',
			ownerVendorId: 'supplier-of-another-tenant'
		});

		expect(PLAIN_REFERENCES.map((column) => row[column]).filter(Boolean)).toEqual([]);
	});

	it('refuses a location with a customer and a supplier as its owner, which MySQL would take', async () => {
		await expect(written({ ownerContactId: 'northwind', ownerVendorId: 'contoso' })).rejects.toThrow(
			/either a customer or a supplier/
		);
	});

	it('takes the other owner off a location an earlier import gave one, and leaves the owners alone otherwise', async () => {
		expect(await written({ ownerVendorId: 'contoso' })).toEqual([
			{ tenantId: TENANT, ownerContactId: null, ownerVendorId: 'contoso-here' }
		]);
		expect(await written({ name: 'Shelf' })).toEqual([{ tenantId: TENANT, name: 'Shelf' }]);
	});

	it('leaves out the path of the archive, whose ids the imported locations do not have', async () => {
		expect(await written({ name: 'Shelf', path: '/central/shelf/' })).toEqual([
			{ tenantId: TENANT, name: 'Shelf' }
		]);
	});

	it('keeps the references the entity declares as relations', () => {
		expect(columnsOf(itemOf(Warehouse))).toEqual(['logoId', ...PLAIN_REFERENCES]);
	});

	it('adds nothing to another table, and maps the references of a plugin table once', () => {
		const others = graph.filter((item) => item !== itemOf(Warehouse));

		expect(others).toContain(itemOf(PluginEntity));
		// Mapped a second time, a reference is looked up by the id it has here, and lost.
		expect(others.filter((item) => columnsOf(item)?.join() !== 'logoId')).toEqual([]);
	});

	it('names columns the entity maps, and imports customers and suppliers before the locations', () => {
		const columns = getMetadataArgsStorage()
			.columns.filter(({ target }) => target === Warehouse)
			.map(({ propertyName }) => propertyName);
		expect(columns).toEqual(expect.arrayContaining(PLAIN_REFERENCES));

		const order = graph.map((item) => item.repository.metadata.target as EntityClass);
		for (const referenced of [OrganizationContact, OrganizationVendor]) {
			expect(order).toContain(referenced);
			expect(order.indexOf(referenced)).toBeLessThan(order.indexOf(Warehouse));
		}
	});
});
