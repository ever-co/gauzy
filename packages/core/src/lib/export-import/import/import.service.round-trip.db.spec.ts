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
		hasRole: () => true,
		hasPermission: () => true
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

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	AfterLoad,
	Column,
	CreateDateColumn,
	DataSource,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	PrimaryGeneratedColumn
} from 'typeorm';
import { EXPORT_MANIFEST_FILE, writeExportManifest } from '../export-manifest';
import { ExportRedacted } from '../export-redact.decorator';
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
const ELSEWHERE = 'c0000000-0000-4000-8000-0000000000c4';

@Entity('picture')
class PictureFixture {
	static loaded = 0;

	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@AfterLoad()
	countLoads() {
		PictureFixture.loaded++;
	}
}

/** A plugin table that holds ids in plain columns, structured values, binary content and a link without a column. */
@Entity('message')
class MessageFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	body: string;

	@Column({ nullable: true })
	replyToId: string;

	@Column({ type: 'simple-json' })
	readers: string[];

	@Column({ type: 'simple-json', nullable: true })
	settings: unknown;

	@Column({ type: 'blob', nullable: true })
	content: Buffer;

	@ManyToOne(() => PictureFixture, { nullable: true, eager: true })
	@JoinColumn()
	picture: PictureFixture;
}

@Entity('recipient')
class RecipientFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column({ unique: true })
	messageId: string;
}

@Entity('webhook')
class WebhookFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@ExportRedacted({ blank: true })
	@Column()
	tokenHash: string;
}

@Entity('role')
class RoleFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	name: string;
}

@Entity('member')
class MemberFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@ManyToOne(() => RoleFixture, { nullable: true })
	@JoinColumn()
	role: RoleFixture;
}

@Entity('webhook_call')
class WebhookCallFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	webhookId: string;
}

@Entity('call_answer')
class CallAnswerFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	callId: string;
}

@Entity('call_note')
class CallNoteFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column({ nullable: true })
	callId: string;
}

/** A revision names the first one, and the first one itself. */
@Entity('document')
class DocumentFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	rootId: string;
}

@Entity('project')
@Index(['tenantId', 'name'], { unique: true })
class ProjectFixture {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	@Column()
	tenantId: string;

	@Column()
	name: string;

	@Column()
	budget: number;

	@CreateDateColumn()
	createdAt: Date;
}

const ENTITIES = [RecipientFixture, MessageFixture, PictureFixture, WebhookFixture, WebhookCallFixture, MemberFixture];

/** What one tenant exports, another one imports: the rows go through the real files and the real writes. */
describe('ImportService: an archive the export wrote', () => {
	let dataSource: DataSource;
	let folder: string;
	/** The import records: tenant and source id to the table and the row it was imported as. */
	let imported: Map<string, { entityType: string; destinationId: string }>;
	let isPluginTable: boolean;

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [...ENTITIES, RoleFixture, ProjectFixture, CallAnswerFixture, CallNoteFixture, DocumentFixture],
			synchronize: true,
			logging: false
		});
		await dataSource.initialize();
		folder = await mkdtemp(join(tmpdir(), 'round-trip-'));
		imported = new Map();
		isPluginTable = true;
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
			excludeGlobalDefaults: true,
			isPluginTable
		}));

	const roleItem = () => ({ ...items()[0], repository: dataSource.getRepository(RoleFixture) });

	async function exportTenant(): Promise<void> {
		mockTenant = TENANT;
		const service = new ExportService({} as any);
		for (const item of [...items(), roleItem()]) {
			await service.getAsCsv({ csvDir: folder } as any, item, { tenantId: TENANT });
		}
		await writeExportManifest(folder);
	}

	async function importIntoNextTenant(tables: any[] = [...items(), roleItem()]): Promise<number> {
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
			buildRepositoriesRelationsGraph: async () => tables
		} as any);
		return await service.parse(folder);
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

	it('writes such a link without loading the record behind it, which can name the row in turn', async () => {
		await dataSource.getRepository(PictureFixture).insert({ id: PICTURE, tenantId: TENANT });
		await message(FIRST, 'with a picture', { picture: { id: PICTURE } });
		const [, messages] = items();
		PictureFixture.loaded = 0;

		await new ExportService({} as any).getAsCsv({ csvDir: folder } as any, messages, { tenantId: TENANT });

		expect(await readFile(join(folder, 'message.csv'), 'utf8')).toContain(PICTURE);
		expect(PictureFixture.loaded).toBe(0);
	});

	it('links the imported rows to each other, whatever order they come in', async () => {
		await dataSource.getRepository(PictureFixture).insert({ id: PICTURE, tenantId: TENANT });
		await message(FIRST, 'an answer', { replyToId: SECOND, picture: { id: PICTURE } });
		await message(SECOND, 'the question');
		await dataSource.getRepository(RecipientFixture).insert({ tenantId: TENANT, messageId: SECOND });

		await exportTenant();
		expect(await importIntoNextTenant()).toBe(0);

		const [answer, question] = await messagesOf(NEXT_TENANT);
		const [picture] = await dataSource.getRepository(PictureFixture).findBy({ tenantId: NEXT_TENANT });
		const [recipient] = await dataSource.getRepository(RecipientFixture).findBy({ tenantId: NEXT_TENANT });
		expect(answer.replyToId).toBe(question.id);
		expect(answer.picture.id).toBe(picture.id);
		expect(recipient.messageId).toBe(question.id);
		expect([SECOND, PICTURE]).not.toEqual(expect.arrayContaining([question.id]));
	});

	it('never adds a role to a row afterwards, because a role is judged with the row that holds it', async () => {
		const role = await dataSource.getRepository(RoleFixture).save({ tenantId: TENANT, name: 'EDITOR' });
		await dataSource.getRepository(MemberFixture).save({ tenantId: TENANT, role });

		await exportTenant();
		await importIntoNextTenant();

		const members = await dataSource
			.getRepository(MemberFixture)
			.find({ where: { tenantId: NEXT_TENANT }, relations: { role: true } });
		expect(await dataSource.getRepository(RoleFixture).countBy({ tenantId: NEXT_TENANT })).toBe(1);
		expect(members).toEqual([expect.objectContaining({ role: null })]);
	});

	describe('a row with a unique index', () => {
		const projectItem = () => ({
			...items()[0],
			repository: dataSource.getRepository(ProjectFixture),
			uniqueIndexes: [['name']]
		});

		const projects = async () =>
			(await dataSource.getRepository(ProjectFixture).findBy({ tenantId: NEXT_TENANT })).map(
				({ name, budget }) => ({ name, budget })
			);

		const importProject = async (budget: number): Promise<void> => {
			await writeFile(
				join(folder, 'project.csv'),
				`id,tenantId,name,budget\n${FIRST},${TENANT},Website,${budget}`
			);
			await importIntoNextTenant([projectItem()]);
		};

		it('is brought up to date by the next import', async () => {
			await importProject(100);
			await importProject(250);

			expect(await projects()).toEqual([{ name: 'Website', budget: 250 }]);
		});

		it('stands for the row the tenant already has under that key', async () => {
			await dataSource
				.getRepository(ProjectFixture)
				.insert({ tenantId: NEXT_TENANT, name: 'Website', budget: 5 });

			await importProject(100);

			expect(await projects()).toEqual([{ name: 'Website', budget: 5 }]);
			expect(imported.has(FIRST)).toBe(true);
		});
	});

	it('keeps an id the archive does not hold', async () => {
		await message(FIRST, 'an answer', { replyToId: ELSEWHERE });

		await exportTenant();
		await importIntoNextTenant();

		const [answer] = await messagesOf(NEXT_TENANT);
		expect(answer.replyToId).toBe(ELSEWHERE);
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

	it('keeps a text of an archive that does not mark its structured values', async () => {
		await message(FIRST, 'a text that looks like one', { settings: 'json:1' });
		await exportTenant();
		const older = { format: 'gauzy-export', version: 1, spreadsheetSafeCells: true };
		await writeFile(join(folder, EXPORT_MANIFEST_FILE), JSON.stringify(older));
		const file = join(folder, 'message.csv');
		await writeFile(file, (await readFile(file, 'utf8')).replace('json:""json:1""', 'json:1'));

		await importIntoNextTenant();

		const [{ settings }] = await messagesOf(NEXT_TENANT);
		expect(settings).toBe('json:1');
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

	it('brings back a text that only looks like a masked credential', async () => {
		const text = '{"password":"********"}';
		await message(FIRST, text);
		await exportTenant();
		await importIntoNextTenant();
		const [copy] = await messagesOf(NEXT_TENANT);
		await dataSource.getRepository(MessageFixture).update(copy.id, { body: 'changed since' });

		await importIntoNextTenant();

		const [again] = await messagesOf(NEXT_TENANT);
		expect(again.body).toBe(text);
	});

	it.each([
		['before the rows it holds', (tables: any[]) => tables],
		['after the rows it holds', (tables: any[]) => [...tables].reverse()]
	])('leaves out a row whose secret the export left out, which comes %s, with those rows', async (_name, order) => {
		await dataSource.getRepository(WebhookFixture).insert({ id: FIRST, tenantId: TENANT, tokenHash: 'a-digest' });
		await dataSource.getRepository(WebhookCallFixture).insert({ tenantId: TENANT, webhookId: FIRST });

		await exportTenant();

		expect(await importIntoNextTenant(order(items()))).toBe(0);
		expect(imported.size).toBe(0);
		expect(await dataSource.getRepository(WebhookFixture).countBy({ tenantId: NEXT_TENANT })).toBe(0);
		expect(await dataSource.getRepository(WebhookCallFixture).countBy({ tenantId: NEXT_TENANT })).toBe(0);
	});

	describe('when a row that was imported before names another row now', () => {
		const importCallOf = async (webhookId: string, tokenHash: string): Promise<void> => {
			await writeFile(join(folder, 'webhook.csv'), `id,tenantId,tokenHash\n${webhookId},${TENANT},${tokenHash}`);
			await writeFile(
				join(folder, 'webhook_call.csv'),
				`id,tenantId,webhookId\n${PICTURE},${TENANT},${webhookId}`
			);
			// The call comes before its webhook.
			await importIntoNextTenant([...items()].reverse());
		};

		const calls = () => dataSource.getRepository(WebhookCallFixture).findBy({ tenantId: NEXT_TENANT });

		beforeEach(async () => await importCallOf(FIRST, 'a-digest'));

		it('keeps the row with its link when the other row is left out', async () => {
			const before = await calls();

			await importCallOf(SECOND, '');

			expect(before).toHaveLength(1);
			expect(before[0].webhookId).toBe(imported.get(FIRST).destinationId);
			expect(await calls()).toEqual(before);
		});

		it('links it to the other row once that one is imported', async () => {
			await importCallOf(SECOND, 'another-digest');

			const [call, ...more] = await calls();
			expect(more).toEqual([]);
			expect(call.webhookId).toBe(imported.get(SECOND).destinationId);
		});
	});

	describe('rows that need one which needs another one itself', () => {
		const CHAIN = [CallNoteFixture, CallAnswerFixture, WebhookCallFixture, WebhookFixture];
		const itemOf = (entity: unknown) => ({ ...items()[0], repository: dataSource.getRepository(entity as never) });
		const rowsOf = async (entity: unknown): Promise<any[]> =>
			await dataSource.getRepository(entity as never).findBy({ tenantId: NEXT_TENANT } as never);

		const importChain = async (tables: unknown[], tokenHash: string): Promise<number> => {
			const files = {
				webhook: `id,tenantId,tokenHash\n${FIRST},${TENANT},${tokenHash}`,
				webhook_call: `id,tenantId,webhookId\n${SECOND},${TENANT},${FIRST}`,
				call_answer: `id,tenantId,callId\n${PICTURE},${TENANT},${SECOND}`,
				call_note: `id,tenantId,callId\n${ELSEWHERE},${TENANT},${SECOND}`
			};
			for (const [table, rows] of Object.entries(files)) {
				await writeFile(join(folder, `${table}.csv`), rows);
			}
			return await importIntoNextTenant(tables.map(itemOf));
		};

		it.each([
			['last', CHAIN],
			['first', [...CHAIN].reverse()],
			['between them', [CallAnswerFixture, WebhookFixture, CallNoteFixture, WebhookCallFixture]]
		])('are linked when that one comes %s', async (_name, tables) => {
			expect(await importChain(tables, 'a-digest')).toBe(0);

			const [[webhook], [call]] = [await rowsOf(WebhookFixture), await rowsOf(WebhookCallFixture)];
			expect(call.webhookId).toBe(webhook.id);
			expect(await rowsOf(CallAnswerFixture)).toEqual([expect.objectContaining({ callId: call.id })]);
			expect(await rowsOf(CallNoteFixture)).toEqual([expect.objectContaining({ callId: call.id })]);
		});

		it.each([
			['last', CHAIN],
			['first', [...CHAIN].reverse()]
		])('are left out with it when it comes %s, unless they can be without', async (_name, tables) => {
			expect(await importChain(tables, '')).toBe(0);

			expect(await rowsOf(WebhookCallFixture)).toEqual([]);
			expect(await rowsOf(CallAnswerFixture)).toEqual([]);
			expect(await rowsOf(CallNoteFixture)).toEqual([expect.objectContaining({ callId: null })]);
		});

		it('keep the link they have when the row they name now is left out, and take the new one otherwise', async () => {
			const importNote = async (webhookId: string, callId: string, tokenHash: string): Promise<unknown> => {
				await writeFile(
					join(folder, 'webhook.csv'),
					`id,tenantId,tokenHash\n${webhookId},${TENANT},${tokenHash}`
				);
				await writeFile(
					join(folder, 'webhook_call.csv'),
					`id,tenantId,webhookId\n${callId},${TENANT},${webhookId}`
				);
				await writeFile(join(folder, 'call_note.csv'), `id,tenantId,callId\n${ELSEWHERE},${TENANT},${callId}`);
				await importIntoNextTenant([CallNoteFixture, WebhookCallFixture, WebhookFixture].map(itemOf));
				const [note, ...more] = await rowsOf(CallNoteFixture);
				expect(more).toEqual([]);
				return note.callId;
			};
			const [NEXT_CALL, LAST_CALL] = ['c5', 'c6'].map((end) => FIRST.replace(/c1$/, end));

			await importNote(FIRST, SECOND, 'a-digest');
			const kept = await importNote(PICTURE, NEXT_CALL, '');
			const moved = await importNote(PICTURE, LAST_CALL, 'another-digest');

			expect(kept).toBe(imported.get(SECOND).destinationId);
			expect(moved).toBe(imported.get(LAST_CALL).destinationId);
		});

		it('are linked within one table, also to themselves', async () => {
			await writeFile(
				join(folder, 'document.csv'),
				`id,tenantId,rootId\n${SECOND},${TENANT},${FIRST}\n${FIRST},${TENANT},${FIRST}`
			);

			expect(await importIntoNextTenant([itemOf(DocumentFixture)])).toBe(0);

			const first = imported.get(FIRST).destinationId;
			expect((await rowsOf(DocumentFixture)).map(({ rootId }) => rootId)).toEqual([first, first]);
		});

		it('are left out and counted when they need each other', async () => {
			await writeFile(
				join(folder, 'document.csv'),
				`id,tenantId,rootId\n${SECOND},${TENANT},${FIRST}\n${FIRST},${TENANT},${SECOND}`
			);

			expect(await importIntoNextTenant([itemOf(DocumentFixture)])).toBe(2);
			expect(await rowsOf(DocumentFixture)).toEqual([]);
		});
	});

	describe('when the database refuses a row', () => {
		beforeEach(async () => {
			await message(FIRST, 'a message');
			// The importing tenant's file names a message nobody holds, and the column takes each message once.
			await dataSource.getRepository(RecipientFixture).insert({ tenantId: TENANT, messageId: ELSEWHERE });
			await exportTenant();
		});

		it('imports the rest and counts the row of a plugin', async () => {
			expect(await importIntoNextTenant()).toBe(1);
			expect(await messagesOf(NEXT_TENANT)).toHaveLength(1);
		});

		it("stops at a row of the platform's own tables", async () => {
			isPluginTable = false;

			await expect(importIntoNextTenant()).rejects.toThrow();
			expect(await messagesOf(NEXT_TENANT)).toHaveLength(0);
		});
	});

	describe('when the database refuses a link that waited for its row', () => {
		beforeEach(async () => {
			await message(FIRST, 'a message');
			await dataSource.getRepository(RecipientFixture).insert([
				{ tenantId: TENANT, messageId: FIRST },
				{ tenantId: TENANT, messageId: SECOND }
			]);
			await exportTenant();
			// The file names one message twice, and the column takes each message once.
			const file = join(folder, 'recipient.csv');
			await writeFile(file, (await readFile(file, 'utf8')).replace(SECOND, FIRST));
		});

		it('takes the row of a plugin back, counts it and imports the rest', async () => {
			expect(await importIntoNextTenant()).toBe(1);

			const [{ id }] = await messagesOf(NEXT_TENANT);
			const recipients = await dataSource.getRepository(RecipientFixture).findBy({ tenantId: NEXT_TENANT });
			expect(recipients.map(({ messageId }) => messageId)).toEqual([id]);
		});

		it("stops at a row of the platform's own tables", async () => {
			isPluginTable = false;

			await expect(importIntoNextTenant()).rejects.toThrow();
		});
	});
});
