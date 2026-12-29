import 'reflect-metadata';

jest.mock('../repositories/repositories.service', () => ({
	RepositoriesService: class RepositoriesService {}
}));
jest.mock('../../core/context', () => ({
	RequestContext: {
		currentTenantId: () => 'a0000000-0000-4000-8000-00000000000a',
		currentUserId: () => 'u0000000-0000-4000-8000-00000000000u',
		hasRole: () => true
	}
}));
jest.mock('../../core/utils', () => ({ convertToDatetime: (value: unknown) => value }));
jest.mock('../../core/entities/internal', () => ({ Organization: class Organization {} }));
jest.mock('../../core/file-storage', () => ({ FileStorage: class FileStorage {} }));
jest.mock('./commands', () => ({
	ImportEntityFieldMapOrCreateCommand: class ImportEntityFieldMapOrCreateCommand {
		constructor(...args: unknown[]) {
			Object.assign(this, { args });
		}
	}
}));
jest.mock('../import-record', () => ({
	ImportRecordFindOrFailCommand: class ImportRecordFindOrFailCommand {},
	ImportRecordUpdateOrCreateCommand: class ImportRecordUpdateOrCreateCommand {}
}));

import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ImportService } from './import.service';
import { ImportEntityFieldMapOrCreateCommand } from './commands';

const TASK = '11111111-1111-4111-8111-111111111111';
const OTHER_TASK = '22222222-2222-4222-8222-222222222222';

const COLUMNS = ['id', 'title', 'url', 'entity', 'entityId', 'targetEntity', 'targetEntityId', 'role', 'linkedBy'];

/** The `resource_link` table as the import reads its mapping. */
const resourceLinkTable = () => ({
	repository: {
		metadata: {
			tableName: 'resource_link',
			columns: COLUMNS.map((propertyName) => ({ propertyName, type: 'varchar' })),
			findColumnWithPropertyName: (name: string) => (name === 'tenantId' ? { propertyName: name } : undefined)
		}
	},
	uniqueConstraints: [],
	foreignKeys: [],
	isCheckRelation: false,
	relations: [] as unknown[]
});

/**
 * An export holds the links between two records beside the links to a URL, in one table. The import gives every record
 * a new id and does not follow the two ids such a link consists of, so the link would name records of the exporting
 * tenant. It also has no title, which the import reads as NULL and the table refuses: one link stopped the import.
 */
describe('ImportService — links between two records', () => {
	let extractPath: string;
	let written: Array<Record<string, unknown>>;
	let service: ImportService;

	const archive = (...links: string[]) =>
		fs.writeFileSync(path.join(extractPath, 'resource_link.csv'), [COLUMNS.join(','), ...links, ''].join('\n'));

	beforeEach(async () => {
		extractPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'import-record-links-'));
		written = [];
		const execute = async (command: unknown) => {
			if (!(command instanceof ImportEntityFieldMapOrCreateCommand)) {
				return undefined;
			}
			const [, , row] = (command as unknown as { args: Array<Record<string, unknown>> }).args;
			if (row['title'] === null) {
				throw new Error('NOT NULL constraint failed: resource_link.title');
			}
			written.push(row);
			return { id: 'created-row' };
		};
		service = new ImportService(
			{ execute } as never,
			{
				baseEntityRelationFields: [],
				buildRepositoriesRelationsGraph: async () => [resourceLinkTable()]
			} as never
		);
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		await fsp.rm(extractPath, { recursive: true, force: true });
		jest.restoreAllMocks();
	});

	it('are left out, and the links to a URL around them are imported', async () => {
		archive(
			`l-1,Offer,https://example.com/offer,Task,${TASK},,,,`,
			`l-2,,,Task,${TASK},Task,${OTHER_TASK},RELATED,PERSON`,
			`l-3,Order,https://example.com/order,Task,${TASK},,,,`
		);

		await service.parse(extractPath, false);

		expect(written.map(({ title, url }) => [title, url])).toEqual([
			['Offer', 'https://example.com/offer'],
			['Order', 'https://example.com/order']
		]);
	});

	it('do not keep out the links of an archive made before a link could point to a record', async () => {
		fs.writeFileSync(
			path.join(extractPath, 'resource_link.csv'),
			`id,title,url,entity,entityId\nl-1,Offer,https://example.com/offer,Task,${TASK}\n`
		);

		await service.parse(extractPath, false);

		expect(written).toEqual([expect.objectContaining({ title: 'Offer', url: 'https://example.com/offer' })]);
	});
});
