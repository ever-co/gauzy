import 'reflect-metadata';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../../core/context';
import { IRepositoryModel, RepositoriesService } from '../repositories/repositories.service';
import { ExportService, IExportJob } from './export.service';

const OWN = 'tenant-own';
const OTHER = 'tenant-other';

class Company {}
class Integration {}
class Label {}

const id = { type: 'varchar', primary: true } as const;
const text = { type: 'varchar', nullable: true } as const;
const company = { type: 'many-to-one', target: () => Company, joinColumn: { name: 'tenantId' } } as const;

const schemaOf = (target: Function, tableName: string) =>
	new EntitySchema<any>({
		target,
		name: target.name,
		tableName,
		columns: { id, name: text, tenantId: text, organizationId: text },
		relations: { tenant: company }
	});

const SCHEMAS = [
	new EntitySchema<any>({ target: Company, name: 'Company', tableName: 'tenant', columns: { id, name: text } }),
	new EntitySchema<any>({
		target: Integration,
		name: 'Integration',
		tableName: 'integration',
		columns: { id, name: text },
		relations: {
			labels: {
				type: 'many-to-many',
				target: () => Label,
				joinTable: {
					name: 'tag_integration',
					joinColumn: { name: 'integrationId' },
					inverseJoinColumn: { name: 'tagId' }
				}
			}
		}
	}),
	schemaOf(Label, 'tag')
];

/**
 * The archive of a tenant is its own data and the rows the platform shares with everybody. The list of tenants came
 * out whole.
 */
describe('ExportService keeps to the exporting tenant', () => {
	let database: DataSource;
	let folder: string;
	let files: Record<string, string>;

	/** One row of the exporting tenant, one of another tenant and one without a tenant. */
	const rowsOf = (table: string) => [
		{ id: `${table}-own`, name: 'own', tenantId: OWN, organizationId: 'org-own' },
		{ id: `${table}-other`, name: 'other', tenantId: OTHER, organizationId: 'org-other' },
		{ id: `${table}-nobody`, name: 'nobody', tenantId: null, organizationId: null }
	];

	const graphOfTheTables = async (): Promise<IRepositoryModel[]> => {
		const repositories = Object.create(RepositoriesService.prototype);
		Object.assign(repositories, {
			_connectionEntityManager: database.manager,
			baseEntityRelationFields: []
		});
		repositories.repositories = [
			{
				repository: database.getRepository(Company),
				substitute: { substituteField: 'id', originalField: 'tenantId' }
			},
			{ repository: database.getRepository(Integration), isStatic: true },
			{ repository: database.getRepository(Label) }
		];
		return repositories.buildRepositoriesRelationsGraph();
	};

	beforeAll(async () => {
		database = await new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			synchronize: true,
			entities: SCHEMAS
		}).initialize();
		await database.getRepository(Company).insert([
			{ id: OWN, name: 'Our company' },
			{ id: OTHER, name: 'Their company' }
		]);
		await database.getRepository(Integration).insert({ id: 'github', name: 'GitHub' });
		await database.getRepository(Label).insert(rowsOf('tag'));
		for (const label of ['tag-own', 'tag-other', 'tag-nobody']) {
			await database.query('INSERT INTO tag_integration ("integrationId", "tagId") VALUES (?, ?)', [
				'github',
				label
			]);
		}

		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(OWN);
		folder = await mkdtemp(join(tmpdir(), 'export-own-company-'));
		const graph = await graphOfTheTables();
		const service = new ExportService({ buildRepositoriesRelationsGraph: async () => graph } as any);
		await service.exportTables({ csvDir: folder } as IExportJob, undefined as any);

		files = {};
		for (const name of await readdir(folder)) {
			files[name] = await readFile(join(folder, name), 'utf8');
		}
	});

	afterAll(async () => {
		jest.restoreAllMocks();
		await database?.destroy();
		await rm(folder, { recursive: true, force: true });
	});

	it('writes the exporting tenant alone into the list of tenants', () => {
		expect(files['tenant.csv']).toContain('Our company');
		expect(files['tenant.csv']).not.toContain('Their company');
	});

	it('writes no row of another tenant into any file', () => {
		const everything = Object.values(files).join('\n');

		expect(everything).not.toMatch(/-other/);
	});

	it('links the shared integrations to own and to shared labels only', () => {
		expect(files['integration.csv']).toContain('GitHub');
		expect(files['tag_integration.csv']).toContain('tag-own');
		expect(files['tag_integration.csv']).toContain('tag-nobody');
	});

	it('adds the shared rows of a core table, as before', () => {
		expect(files['tag.csv']).toContain('tag-own');
		expect(files['tag.csv']).toContain('tag-nobody');
	});
});
