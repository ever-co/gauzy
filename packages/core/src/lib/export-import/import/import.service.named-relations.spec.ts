import 'reflect-metadata';

jest.mock('../repositories/repositories.service', () => ({
	RepositoriesService: class RepositoriesService {}
}));
jest.mock('../../core/context', () => ({
	RequestContext: {
		currentTenantId: () => 'a0000000-0000-4000-8000-00000000000a',
		hasRole: () => false
	}
}));
jest.mock('../../core/utils', () => ({ convertToDatetime: (value: unknown) => value }));
jest.mock('../../core/entities/internal', () => ({ Organization: class Organization {} }));
jest.mock('../../core/file-storage', () => ({ FileStorage: class FileStorage {} }));
jest.mock('../import-record', () => ({
	ImportRecordFindOrFailCommand: class ImportRecordFindOrFailCommand {
		constructor(readonly input: unknown) {}
	},
	ImportRecordUpdateOrCreateCommand: class ImportRecordUpdateOrCreateCommand {
		constructor(readonly input: unknown) {}
	}
}));

import { Column, DataSource, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { ImportEntityFieldMapOrCreateCommand } from './commands';
import { ImportEntityFieldMapOrCreateHandler } from './commands/handlers/import-entity-field-map-or-create.handler';
import { ImportRecordFindOrFailCommand, ImportRecordUpdateOrCreateCommand } from '../import-record';
import { ImportService } from './import.service';

/** The importing tenant, as the mocked request context answers it. */
const TENANT = 'a0000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = 'b0000000-0000-4000-8000-00000000000b';

@Entity('tenant')
class TenantFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;
}

@Entity('image_asset')
class ImageFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column({ nullable: true })
	tenantId: string;
}

/** A table whose tenant key has a column of its own, and whose image key has none, as `equipment` is declared. */
@Entity('equipment')
class EquipmentFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	name: string;

	@ManyToOne(() => TenantFixture, { nullable: true })
	@JoinColumn()
	tenant: TenantFixture;

	@Column({ nullable: true })
	tenantId: string;

	@ManyToOne(() => ImageFixture, { nullable: true })
	@JoinColumn()
	image: ImageFixture;
}

const OWN_IMAGE = 'c0000000-0000-4000-8000-0000000000c1';
const OTHER_IMAGE = 'c0000000-0000-4000-8000-0000000000c2';

/**
 * An archive row names a relation by itself (`tenant`, `image`) as well as by its key. TypeORM writes a bare id given
 * for a relation as its foreign key, over the mapped column, so these rows go through the real write.
 */
describe('ImportService: the relations an archive row names', () => {
	let dataSource: DataSource;
	let service: ImportService;
	/** The import records: `<table>:<source id>` to the row it was imported as. */
	let imported: Map<string, string>;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [TenantFixture, ImageFixture, EquipmentFixture],
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		await dataSource.getRepository(TenantFixture).insert([{ id: TENANT }, { id: OTHER_TENANT }]);
		await dataSource.getRepository(ImageFixture).insert([
			{ id: OWN_IMAGE, tenantId: TENANT },
			{ id: OTHER_IMAGE, tenantId: OTHER_TENANT }
		]);

		imported = new Map();
		const commandBus: any = {
			execute: async (command: any) => {
				if (command instanceof ImportEntityFieldMapOrCreateCommand) {
					return await new ImportEntityFieldMapOrCreateHandler(commandBus).execute(command);
				}
				const { entityType, sourceId, destinationId } = command.input;
				if (command instanceof ImportRecordUpdateOrCreateCommand) {
					imported.set(`${entityType}:${sourceId}`, destinationId);
					return undefined;
				}
				expect(command).toBeInstanceOf(ImportRecordFindOrFailCommand);
				const known = imported.get(`${entityType}:${sourceId}`);
				return known ? { success: true, record: { destinationId: known } } : { success: false };
			}
		};
		service = new ImportService(commandBus, { baseEntityRelationFields: [] } as any);
	});

	afterEach(async () => {
		await dataSource.destroy();
	});

	/** Imports one row and answers what the table then holds. */
	async function importRow(row: Record<string, unknown>) {
		const item = { repository: dataSource.getRepository(EquipmentFixture), uniqueConstraints: [], foreignKeys: [] };
		await service.migrateImportEntityRecord(item as any, { ...row });
		return await dataSource.query('SELECT "name", "tenantId", "imageId" FROM "equipment"');
	}

	it("writes a new row into the importer's tenant, whatever tenant it names", async () => {
		const rows = await importRow({ id: 'source-1', name: 'Laptop', tenantId: OTHER_TENANT, tenant: OTHER_TENANT });

		expect(rows).toEqual([{ name: 'Laptop', tenantId: TENANT, imageId: null }]);
	});

	it("keeps a row imported before in the importer's tenant", async () => {
		await importRow({ id: 'source-1', name: 'Laptop' });
		const rows = await importRow({ id: 'source-1', name: 'Laptop 2', tenant: OTHER_TENANT });

		expect(rows).toEqual([{ name: 'Laptop 2', tenantId: TENANT, imageId: null }]);
	});

	it("does not link a row to another tenant's record", async () => {
		const rows = await importRow({ id: 'source-1', name: 'Laptop', image: OTHER_IMAGE });

		expect(rows).toEqual([{ name: 'Laptop', tenantId: TENANT, imageId: null }]);
	});

	it('keeps a link to a record of the tenant, by its id or by the id an archive gave it', async () => {
		imported.set('image_asset:source-image', OWN_IMAGE);

		await importRow({ id: 'source-1', name: 'By id', image: OWN_IMAGE });
		const rows = await importRow({ id: 'source-2', name: 'By archive id', image: 'source-image' });

		expect(rows).toHaveLength(2);
		expect(rows.map((row: { imageId: string }) => row.imageId)).toEqual([OWN_IMAGE, OWN_IMAGE]);
	});

	it('imports a row whose relation cell is empty, as an export writes it', async () => {
		const rows = await importRow({ id: 'source-1', name: 'Laptop', tenantId: OTHER_TENANT, image: '' });

		expect(rows).toEqual([{ name: 'Laptop', tenantId: TENANT, imageId: null }]);
	});
});
