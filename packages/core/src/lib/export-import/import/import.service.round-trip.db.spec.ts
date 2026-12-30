import 'reflect-metadata';

/** The tenant that exports first and imports then, as the mocked request context answers it. */
let mockTenant = '';

jest.mock('../repositories/repositories.service', () => ({
	RepositoriesService: class RepositoriesService {}
}));
jest.mock('../../core/context', () => ({
	RequestContext: {
		currentTenantId: () => mockTenant,
		currentUserId: () => 'd0000000-0000-4000-8000-00000000000d',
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

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Column, DataSource, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { ExportService } from '../export/export.service';
import { ImportRecordFindOrFailCommand, ImportRecordUpdateOrCreateCommand } from '../import-record';
import { ImportEntityFieldMapOrCreateCommand } from './commands';
import { ImportEntityFieldMapOrCreateHandler } from './commands/handlers/import-entity-field-map-or-create.handler';
import { ImportService } from './import.service';

const TENANT = 'a0000000-0000-4000-8000-00000000000a';
const NEXT_TENANT = 'b0000000-0000-4000-8000-00000000000b';
const FIRST = 'c0000000-0000-4000-8000-0000000000c1';
const SECOND = 'c0000000-0000-4000-8000-0000000000c2';
const PICTURE = 'c0000000-0000-4000-8000-0000000000c3';

@Entity('picture')
class PictureFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;
}

/** A plugin table that holds structured values, binary content and a link without a column. */
@Entity('message')
class MessageFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	body: string;

	@Column({ type: 'simple-json' })
	readers: string[];

	@Column({ type: 'simple-json', nullable: true })
	settings: unknown;

	@Column({ type: 'blob', nullable: true })
	content: Buffer;

	@ManyToOne(() => PictureFixture, { nullable: true })
	@JoinColumn()
	picture: PictureFixture;
}

const ENTITIES = [MessageFixture, PictureFixture];

/** What one tenant exports, another one imports: the rows go through the real files and the real writes. */
describe('ImportService: an archive the export wrote', () => {
	let dataSource: DataSource;
	let folder: string;
	/** The import records: tenant and source id to the table and the row it was imported as. */
	let imported: Map<string, { entityType: string; destinationId: string }>;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: ENTITIES,
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		folder = await mkdtemp(join(tmpdir(), 'round-trip-'));
		imported = new Map();
		jest.spyOn(console, 'log').mockImplementation();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await dataSource.destroy();
		await rm(folder, { recursive: true, force: true });
	});

	const items = (): any[] =>
		ENTITIES.map((entity) => ({
			repository: dataSource.getRepository(entity as never),
			uniqueConstraints: [],
			foreignKeys: [],
			relations: [],
			excludeGlobalDefaults: true
		}));

	async function exportTenant(): Promise<void> {
		mockTenant = TENANT;
		const service = new ExportService({} as any);
		for (const item of items()) {
			await service.getAsCsv({ csvDir: folder } as any, item, { tenantId: TENANT });
		}
	}

	async function importIntoNextTenant(): Promise<void> {
		mockTenant = NEXT_TENANT;
		const commandBus: any = {
			execute: async (command: any) => {
				if (command instanceof ImportEntityFieldMapOrCreateCommand) {
					return await new ImportEntityFieldMapOrCreateHandler(commandBus).execute(command);
				}
				const { entityType, sourceId, destinationId } = command.input;
				if (command instanceof ImportRecordUpdateOrCreateCommand) {
					imported.set(sourceId, { entityType, destinationId });
					return undefined;
				}
				expect(command).toBeInstanceOf(ImportRecordFindOrFailCommand);
				const known = imported.get(sourceId);
				const isFound = !!known && (!entityType || known.entityType === entityType);
				return isFound ? { success: true, record: known } : { success: false };
			}
		};
		const service = new ImportService(commandBus, {
			baseEntityRelationFields: [],
			buildRepositoriesRelationsGraph: async () => items()
		} as any);
		await service.parse(folder);
	}

	const messagesOf = async (tenantId: string) =>
		await dataSource.getRepository(MessageFixture).find({
			where: { tenantId },
			relations: { picture: true },
			order: { body: 'ASC' }
		});

	const message = (id: string, body: string, values: object = {}) =>
		dataSource.getRepository(MessageFixture).save({ id, tenantId: TENANT, body, readers: [], ...values });

	it('writes a link whose foreign key is no property of the entity', async () => {
		await dataSource.getRepository(PictureFixture).insert({ id: PICTURE, tenantId: TENANT });
		await message(FIRST, 'without a picture');
		await message(SECOND, 'with a picture', { picture: { id: PICTURE } });

		await exportTenant();

		expect(await readFile(join(folder, 'message.csv'), 'utf8')).toContain(PICTURE);
	});

	it('brings structured values, empty lists and binary content back', async () => {
		const settings = { theme: 'dark', rows: [1, 2], nested: { note: 'a "quoted", text' } };
		const content = Buffer.from([0, 255, 128, 7]);
		await message(FIRST, 'complete', { settings, content });

		await exportTenant();
		await importIntoNextTenant();

		const [copy] = await messagesOf(NEXT_TENANT);
		expect(copy.settings).toEqual(settings);
		expect(copy.readers).toEqual([]);
		expect(Buffer.from(copy.content)).toEqual(content);
	});

	it('leaves the settings a row has when the archive only holds a masked credential of them', async () => {
		await message(FIRST, 'connected', { settings: { apiKey: 'first-key' } });
		await exportTenant();
		await importIntoNextTenant();
		const [copy] = await messagesOf(NEXT_TENANT);
		expect(copy.settings).toEqual({ apiKey: '********' });

		await dataSource
			.getRepository(MessageFixture)
			.update(copy.id, { settings: { apiKey: 'entered-again' } as any });
		await importIntoNextTenant();

		const [again] = await messagesOf(NEXT_TENANT);
		expect(again.settings).toEqual({ apiKey: 'entered-again' });
	});
});
