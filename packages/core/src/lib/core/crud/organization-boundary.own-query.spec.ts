// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../entities/internal';

import { DataSource, EntityMetadata, Table } from 'typeorm';
import { AccountingTemplate } from '../../accounting-template/accounting-template.entity';
import { AccountingTemplateService } from '../../accounting-template/accounting-template.service';
import { TypeOrmAccountingTemplateRepository } from '../../accounting-template/repository/type-orm-accounting-template.repository';
import { Candidate } from '../../candidate/candidate.entity';
import { CandidateService } from '../../candidate/candidate.service';
import { TypeOrmCandidateRepository } from '../../candidate/repository/type-orm-candidate.repository';
import { EmailHistory } from '../../email-history/email-history.entity';
import { EmailHistoryService } from '../../email-history/email-history.service';
import { TypeOrmEmailHistoryRepository } from '../../email-history/repository/type-orm-email-history.repository';
import { EmailTemplate } from '../../email-template/email-template.entity';
import { EmailTemplateService } from '../../email-template/email-template.service';
import { TypeOrmEmailTemplateRepository } from '../../email-template/repository/type-orm-email-template.repository';
import { Employee } from '../../employee/employee.entity';
import { EmployeeService } from '../../employee/employee.service';
import { TypeOrmEmployeeRepository } from '../../employee/repository/type-orm-employee.repository';
import { RequestContext } from '../context';
import { coreEntities } from '../entities';
import { mikroOrmOrganizationBoundary } from './organization-boundary';

/**
 * The list reads that build their own query instead of the CRUD base's keep the caller inside their organization when
 * the request names none: `TenantOrganizationBaseDTO` accepts one without an `organizationId` when it carries
 * `sentTo` or an `organization` object. Over the real services and entities, on SQLite.
 */

const TENANT = '7b000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = '7b000000-0000-4000-8000-00000000000b';
const OWN = '7b000000-0000-4000-8000-0000000000a1';
const SIBLING = '7b000000-0000-4000-8000-0000000000a2';
const USER = '7b000000-0000-4000-8000-0000000000b1';

/** One row per scope, under the id the assertions name it by. */
const ROWS = {
	own: { id: '7b000000-0000-4000-8000-0000000000c1', tenantId: TENANT, organizationId: OWN },
	sibling: { id: '7b000000-0000-4000-8000-0000000000c2', tenantId: TENANT, organizationId: SIBLING },
	tenantWide: { id: '7b000000-0000-4000-8000-0000000000c3', tenantId: TENANT, organizationId: null },
	otherTenant: { id: '7b000000-0000-4000-8000-0000000000c4', tenantId: OTHER_TENANT, organizationId: null }
};
type RowName = keyof typeof ROWS;

const TIMEOUT = 5 * 60 * 1000;

describe('Lists that build their own query: the organization boundary on SQLite', () => {
	let dataSource: DataSource;
	let lists: Record<string, (where: Record<string, unknown>) => Promise<{ items: { id?: string }[] }>>;

	/** The table of an entity, and the join tables of its many-to-many relations. */
	async function createTables(names: string[]): Promise<void> {
		const queryRunner = dataSource.createQueryRunner();
		const tables = new Map<string, EntityMetadata>();
		for (const name of names) {
			const metadata = dataSource.getMetadata(name);
			tables.set(metadata.tableName, metadata);
			for (const relation of metadata.manyToManyRelations) {
				const junction = relation.junctionEntityMetadata;
				if (junction) {
					tables.set(junction.tableName, junction);
				}
			}
		}
		for (const metadata of tables.values()) {
			await queryRunner.createTable(Table.create(metadata, dataSource.driver));
		}
	}

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables these lists read exist, so the keys that point at the others are not checked.
		await dataSource.query('PRAGMA foreign_keys = OFF');
		await createTables([
			'AccountingTemplate',
			'Candidate',
			'EmailHistory',
			'EmailTemplate',
			'Employee',
			'Organization',
			'Tag',
			'User'
		]);

		for (const [name, scope] of Object.entries(ROWS)) {
			const template = { ...scope, name, languageCode: 'en', mjml: '', hbs: '' };
			await dataSource.getRepository('AccountingTemplate').insert({ ...template, templateType: 'invoice' });
			await dataSource.getRepository('EmailTemplate').insert(template);
			await dataSource.getRepository('EmailHistory').insert({
				...scope,
				name,
				content: '',
				email: 'ann@example.com',
				emailTemplateId: scope.id
			});
			// A user has one candidate and one employee, so each row names a user of its own.
			await dataSource.getRepository('Candidate').insert({ ...scope, userId: scope.id });
			await dataSource.getRepository('Employee').insert({ ...scope, userId: scope.id });
		}

		const noMikroOrm = {} as never;
		const accountingTemplates = new AccountingTemplateService(
			new TypeOrmAccountingTemplateRepository(dataSource.getRepository(AccountingTemplate)),
			noMikroOrm
		);
		const candidates = new CandidateService(
			new TypeOrmCandidateRepository(dataSource.getRepository(Candidate)),
			noMikroOrm
		);
		const emails = new EmailHistoryService(
			new TypeOrmEmailHistoryRepository(dataSource.getRepository(EmailHistory)),
			noMikroOrm
		);
		const emailTemplates = new EmailTemplateService(
			new TypeOrmEmailTemplateRepository(dataSource.getRepository(EmailTemplate)),
			noMikroOrm
		);
		const employees = new EmployeeService(
			new TypeOrmEmployeeRepository(dataSource.getRepository(Employee)),
			noMikroOrm
		);
		lists = {
			'accounting templates': (where) => accountingTemplates.findAll({ where } as never),
			candidates: (where) => candidates.pagination({ where }),
			'email history': (where) => emails.findAll({ where } as never),
			'email templates': (where) => emailTemplates.findAll({ where } as never),
			employees: (where) => employees.pagination({ where } as never)
		};
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	afterEach(() => jest.restoreAllMocks());

	/** Signs a user of the tenant in, with a token for their own organization. */
	function signIn({ isTenantAdmin }: { isTenantAdmin: boolean }): void {
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
			id: USER,
			tenantId: TENANT,
			lastOrganizationId: OWN
		} as never);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(isTenantAdmin);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
	}

	/** Which of the rows a list answers. */
	async function answered(list: string, where: Record<string, unknown>): Promise<RowName[]> {
		const { items } = await lists[list](where);
		const ids = new Set(items.map(({ id }) => id));
		return (Object.keys(ROWS) as RowName[]).filter((name) => ids.has(ROWS[name].id));
	}

	const LISTS = ['accounting templates', 'candidates', 'email templates', 'employees'];

	/** What a request may carry instead of an `organizationId`. */
	const UNNAMED = [
		['`sentTo`', { sentTo: SIBLING }],
		['an `organization` object', { organization: { id: OWN } }]
	] as const;

	describe.each(LISTS)('%s', (list) => {
		it.each(UNNAMED)('answers no row of a sibling organization to a request with %s', async (_, where) => {
			signIn({ isTenantAdmin: false });

			expect(await answered(list, where)).toEqual(['own', 'tenantWide']);
		});

		it('answers the organization the request names, as before', async () => {
			signIn({ isTenantAdmin: false });

			expect(await answered(list, { organizationId: OWN })).toEqual(['own']);
		});

		it('still answers every organization of the tenant to a tenant administrator', async () => {
			signIn({ isTenantAdmin: true });

			expect(await answered(list, { sentTo: SIBLING })).toEqual(['own', 'sibling', 'tenantWide']);
		});
	});

	// This list always compares the organization, and a missing one equals no row: it answered nothing before the
	// boundary was added to it as well, to any caller.
	describe('email history', () => {
		it.each(UNNAMED)('answers no row to a request with %s', async (_, where) => {
			signIn({ isTenantAdmin: false });
			expect(await answered('email history', where)).toEqual([]);

			signIn({ isTenantAdmin: true });
			expect(await answered('email history', where)).toEqual([]);
		});

		it('answers the organization the request names, as before', async () => {
			signIn({ isTenantAdmin: false });

			expect(await answered('email history', { organizationId: OWN })).toEqual(['own']);
		});
	});

	it('states the same boundary for MikroORM, and none for a caller who is not confined', () => {
		signIn({ isTenantAdmin: false });
		expect(mikroOrmOrganizationBoundary()).toEqual({
			$and: [{ $or: [{ organizationId: OWN }, { organizationId: null }] }]
		});

		signIn({ isTenantAdmin: true });
		expect(mikroOrmOrganizationBoundary()).toEqual({});
	});
});
