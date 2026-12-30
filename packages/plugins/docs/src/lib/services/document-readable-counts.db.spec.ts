/**
 * The number beside a page (its children) and beside a category (its documents) counted every row, so a member read
 * from it how many private pages a colleague keeps there. Both numbers now follow the condition of the list itself.
 *
 * `@gauzy/core` boots the whole application graph on import, so it is doubled at the module boundary. What is real is
 * what decides the numbers: the three services and the SQL they state, run by an in-memory database.
 */
const caller = {
	userId: 'user-1',
	employeeId: 'employee-1' as string | null,
	permissions: [] as string[]
};

jest.mock('@gauzy/core', () => ({
	FavoriteService: () => () => undefined,
	EventBus: class {},
	MentionService: class {},
	CreateEntitySubscriptionEvent: class {},
	Employee: class {},
	OrganizationTeamEmployee: class {},
	RolePermission: class {},
	User: class {},
	RequestContext: {
		currentTenantId: () => 'tenant-1',
		currentOrganizationId: () => 'org-1',
		currentUserId: () => caller.userId,
		currentUser: () => ({ id: caller.userId, employeeId: caller.employeeId }),
		currentRequestContext: () => ({}),
		hasPermission: (permission: string) => caller.permissions.includes(permission)
	},
	TenantAwareCrudService: class {
		constructor(protected readonly typeOrmRepository: unknown) {}

		protected organizationBoundary(): null {
			return null;
		}
	},
	prepareSQLQuery: (sql: string) => sql,
	sanitizeRichHtml: (html: string) => html,
	parseFindOptionsRelations: () => ({})
}));
jest.mock('../entities/document.entity', () => ({ Document: class Document {} }));
jest.mock('../entities/document-category.entity', () => ({ DocumentCategory: class DocumentCategory {} }));
jest.mock('../entities/document-link.entity', () => ({ DocumentLink: class {} }));
jest.mock('../events/document.event', () => ({ DocumentEvent: class {} }));
jest.mock('../repositories/type-orm-document.repository', () => ({ TypeOrmDocumentRepository: class {} }));
jest.mock('../repositories/type-orm-document-category.repository', () => ({
	TypeOrmDocumentCategoryRepository: class {}
}));
jest.mock('../repositories/type-orm-document-link.repository', () => ({ TypeOrmDocumentLinkRepository: class {} }));
jest.mock('../repositories/type-orm-document-share.repository', () => ({ TypeOrmDocumentShareRepository: class {} }));
jest.mock('../repositories/mikro-orm-document.repository', () => ({ MikroOrmDocumentRepository: class {} }));
jest.mock('../repositories/mikro-orm-document-category.repository', () => ({
	MikroOrmDocumentCategoryRepository: class {}
}));
jest.mock('./document-version.service', () => ({ DocumentVersionService: class {} }));
jest.mock('./document-settings.service', () => ({ DocumentSettingsService: class {} }));
jest.mock('../dto', () => ({}));

import { DataSource, EntitySchema } from 'typeorm';
import { DocumentShareAccessEnum, DocumentVisibilityEnum, PermissionsEnum } from '@gauzy/contracts';
import { DocumentCategory } from '../entities/document-category.entity';
import { Document } from '../entities/document.entity';
import { DocumentAccessService } from './document-access.service';
import { DocumentCategoryService } from './document-category.service';
import { DOCUMENT_LIST_COLUMNS, DocumentService } from './document.service';

const listColumns = Object.fromEntries(
	DOCUMENT_LIST_COLUMNS.map((name) => [name, { type: 'varchar', nullable: true, primary: name === 'id' }])
);

const DOCUMENT_SCHEMA = new EntitySchema<any>({
	name: 'Document',
	target: Document,
	tableName: 'document',
	columns: {
		...(listColumns as object),
		isArchived: { type: 'boolean', default: false },
		contentJson: { type: 'text', nullable: true },
		extractedText: { type: 'text', nullable: true },
		deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
	}
});

const CATEGORY_SCHEMA = new EntitySchema<any>({
	name: 'DocumentCategory',
	target: DocumentCategory,
	tableName: 'document_category',
	columns: {
		id: { type: 'varchar', primary: true },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' },
		name: { type: 'varchar' }
	}
});

const { ORGANIZATION, PRIVATE, TEAM } = DocumentVisibilityEnum;

/** A page of a colleague under the handbook, filed in the category, unless a case says otherwise. */
const page = (id: string, visibility: DocumentVisibilityEnum, overrides: object = {}) => ({
	id,
	name: id,
	tenantId: 'tenant-1',
	organizationId: 'org-1',
	createdByUserId: 'user-2',
	parentId: 'handbook',
	visibility,
	...overrides
});

describe('The numbers beside a page and a category count what the caller may read', () => {
	let database: DataSource;
	let documents: DocumentService;
	let categories: DocumentCategoryService;

	beforeAll(async () => {
		database = await new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			synchronize: true,
			entities: [DOCUMENT_SCHEMA, CATEGORY_SCHEMA]
		}).initialize();
		await database.query('CREATE TABLE document_category_document (documentId varchar, documentCategoryId varchar)');
		await database.query(
			'CREATE TABLE document_share (documentId varchar, tenantId varchar, employeeId varchar, teamId varchar, access varchar, deletedAt datetime)'
		);
		await database.query(
			'CREATE TABLE organization_team_employee (organizationTeamId varchar, employeeId varchar, deletedAt datetime)'
		);

		const children = [
			page('published', ORGANIZATION),
			page('own-draft', PRIVATE, { createdByUserId: 'user-1' }),
			page('shared-draft', PRIVATE),
			page('team-page', TEAM, { organizationTeamId: 'team-1' }),
			page('colleague-draft', PRIVATE),
			page('other-team-page', TEAM, { organizationTeamId: 'team-2' }),
			page('trashed', ORGANIZATION, { deletedAt: new Date('2026-12-01T00:00:00.000Z') })
		];
		// Read before the insert, which writes generated values back into the rows.
		const childIds = children.map(({ id }) => id);
		await database.getRepository(Document).insert([page('handbook', ORGANIZATION, { parentId: null }), ...children]);
		await database.getRepository(DocumentCategory).insert({
			id: 'contracts',
			tenantId: 'tenant-1',
			organizationId: 'org-1',
			name: 'Contracts'
		} as never);
		for (const id of childIds) {
			await database.query('INSERT INTO document_category_document VALUES (?, ?)', [id, 'contracts']);
		}
		await database.query('INSERT INTO document_share VALUES (?, ?, ?, NULL, ?, NULL)', [
			'shared-draft',
			'tenant-1',
			'employee-1',
			DocumentShareAccessEnum.VIEW
		]);
		await database.query('INSERT INTO organization_team_employee VALUES (?, ?, NULL)', ['team-1', 'employee-1']);

		const none = {} as never;
		const access = new DocumentAccessService({ manager: database.manager } as never);
		const repository = database.getRepository(Document) as never;
		documents = new DocumentService(repository, none, none, none, access, none, none, none, none, none);
		categories = new DocumentCategoryService(database.getRepository(DocumentCategory) as never, none, documents);
	});

	afterAll(() => database?.destroy());

	beforeEach(() => {
		caller.userId = 'user-1';
		caller.employeeId = 'employee-1';
		caller.permissions = [];
	});

	const numbers = async () => {
		const { items } = await documents.getDocuments({ take: 10 } as never);
		const handbook = items.find(({ id }) => id === 'handbook') as any;
		const [category] = (await categories.getCategories({ take: 10 } as never)).items as any[];
		const children = await documents.getDocuments({ parentId: 'handbook' } as never);

		return { children: handbook.childrenCount, documents: category.documentCount, listed: children.total };
	};

	it('leaves out the pages of a colleague and of a team the caller is not in', async () => {
		await expect(numbers()).resolves.toEqual({ children: 4, documents: 4, listed: 4 });
	});

	it('follows a caller without an employee record', async () => {
		caller.userId = 'user-3';
		caller.employeeId = null;

		await expect(numbers()).resolves.toEqual({ children: 1, documents: 1, listed: 1 });
	});

	it('CONTROL: counts every page for whoever manages documents', async () => {
		caller.permissions = [PermissionsEnum.DOCS_MANAGE];

		await expect(numbers()).resolves.toEqual({ children: 6, documents: 6, listed: 6 });
	});
});
