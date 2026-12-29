import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The members of a department and of an employment type are links to employees: saving either one never writes the
 * employees it names. The department form sends whole employee rows back, so the rows are accepted and only linked.
 * Each case runs the real services over the real entities on both ORMs, against one better-sqlite3 file.
 */

const TIMEOUT = 15 * 60 * 1000;

type Row = Record<string, any>;
type Orm = 'typeorm' | 'mikro-orm';

const id = (suffix: string) => `6d2e0f31-0000-4000-8000-00000000${suffix}`;

const TENANT = id('a001');
const ORG = id('b001');
const CALLER = id('c001');
const MEMBER_USER = id('c002');
const MEMBER = id('d001');

const scope = { tenantId: TENANT, organizationId: ORG };

const GROUPS = [
	{ group: 'department', service: 'OrganizationDepartmentService', pivot: 'organization_department_employee' },
	{
		group: 'employment type',
		service: 'OrganizationEmploymentTypeService',
		pivot: 'organization_employment_type_employee'
	}
];
const ORMS: Orm[] = ['typeorm', 'mikro-orm'];
const CASES = ORMS.flatMap((orm) => GROUPS.map((group) => ({ orm, ...group })));

describe('the members of a department and of an employment type are links, on TypeORM and on MikroORM', () => {
	const file = path.join(os.tmpdir(), `gauzy-department-members-${process.pid}-${Date.now()}.sqlite3`);

	let loaded: Row = {};
	let dataSource: any;
	let orm: any;

	/** The service over both ORMs' repositories, as the module builds it, answering on the ORM named. */
	const build = (service: string, ormType: Orm): Row => {
		const { Service, Entity, TypeOrmRepository, MikroOrmRepository } = loaded[service];
		const instance = new Service(
			new TypeOrmRepository(dataSource.getRepository(Entity)),
			// A fork per call, so one case's identity map never answers for another's rows.
			new MikroOrmRepository(orm.em.fork(), Entity)
		);
		// The ORM is a module constant of the CRUD base, read when the registry loaded.
		Object.defineProperty(instance, 'ormType', { get: () => ormType });
		return instance;
	};

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns = Object.keys(row);
		const names = columns.map((column) => `"${column}"`).join(', ');
		const values = columns.map(() => '?').join(', ');
		await dataSource.query(
			`INSERT INTO "${table}" (${names}) VALUES (${values})`,
			columns.map((column) => row[column])
		);
	};

	const storedMember = async (): Promise<Row> => {
		const [row] = await dataSource.query(
			`SELECT "isActive", "isArchived", "billRateValue" FROM "employee" WHERE "id" = ?`,
			[MEMBER]
		);
		return { isActive: !!row.isActive, isArchived: !!row.isArchived, billRateValue: row.billRateValue };
	};

	const linkedTo = async (pivot: string): Promise<string[]> => {
		const rows = await dataSource.query(`SELECT "employeeId" FROM "${pivot}"`);
		return rows.map((row: Row) => row.employeeId);
	};

	beforeAll(async () => {
		const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
		process.env.DB_ORM = 'mikro-orm';
		process.env.DB_TYPE = 'better-sqlite3';

		try {
			await jest.isolateModulesAsync(async () => {
				// MikroORM keeps decorator metadata in a process-wide store; this load's decorators write the
				// mapping under test into an empty one.
				require('@mikro-orm/core').MetadataStorage.clear();

				// Must be first: loads the entity graph before a service pulls an entity.
				const entities = require('../core/entities/internal');

				const { coreEntities } = require('../core/entities');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');

				const types = '../organization-employment-type';
				loaded = {
					RequestContext: require('../core/context/request-context').RequestContext,
					OrganizationDepartmentService: {
						Service: require('./organization-department.service').OrganizationDepartmentService,
						Entity: entities.OrganizationDepartment,
						TypeOrmRepository: require('./repository/type-orm-organization-department.repository')
							.TypeOrmOrganizationDepartmentRepository,
						MikroOrmRepository: require('./repository/mikro-orm-organization-department.repository')
							.MikroOrmOrganizationDepartmentRepository
					},
					OrganizationEmploymentTypeService: {
						Service: require(`${types}/organization-employment-type.service`)
							.OrganizationEmploymentTypeService,
						Entity: entities.OrganizationEmploymentType,
						TypeOrmRepository: require(`${types}/repository/type-orm-organization-employment-type.repository`)
							.TypeOrmOrganizationEmploymentTypeRepository,
						MikroOrmRepository: require(`${types}/repository/mikro-orm-organization-employment-type.repository`)
							.MikroOrmOrganizationEmploymentTypeRepository
					}
				};

				// TypeORM creates the tables, as the migrations do in an installation; both ORMs then use them.
				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: file,
					entities: coreEntities,
					synchronize: true,
					logging: false,
					invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				});
				await dataSource.initialize();

				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: file,
					entities: coreEntities,
					namingStrategy: EntityCaseNamingStrategy,
					extensions: [SoftDeleteHandler],
					autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
			});
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) {
					delete process.env[key];
				} else {
					process.env[key] = value;
				}
			}
		}

		await dataSource.query('PRAGMA foreign_keys = OFF');
		await insert('tenant', { id: TENANT, name: 'tenant' });
		await insert('user', { id: CALLER, tenantId: TENANT });
		await insert('user', { id: MEMBER_USER, tenantId: TENANT });
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
	}, TIMEOUT);

	beforeEach(async () => {
		await dataSource.query(`DELETE FROM "employee"`);
		for (const { pivot } of GROUPS) {
			await dataSource.query(`DELETE FROM "${pivot}"`);
		}
		await insert('employee', {
			id: MEMBER,
			userId: MEMBER_USER,
			isActive: 1,
			isArchived: 0,
			billRateValue: 50,
			...scope
		});

		const context = loaded.RequestContext;
		const user = { id: CALLER, tenantId: TENANT, lastOrganizationId: ORG, role: { tenantId: TENANT } };
		jest.spyOn(context, 'currentUser').mockReturnValue(user);
		jest.spyOn(context, 'currentUserId').mockReturnValue(CALLER);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(null);
		jest.spyOn(context, 'hasRoles').mockReturnValue(false);
		jest.spyOn(context, 'hasPermission').mockReturnValue(true);
		jest.spyOn(context, 'hasAnyPermission').mockReturnValue(true);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		try {
			fs.unlinkSync(file);
		} catch {
			// The file is the operating system's temporary data; a handle still open leaves it to be cleaned there.
		}
	});

	it.each(CASES)('$orm: saving a $group links the employees it names and writes none of them', async (one) => {
		const { orm: ormType, service, pivot } = one;
		const created = await build(service, ormType).create({ name: 'Group', ...scope });

		await build(service, ormType).create({
			id: created.id,
			name: 'Renamed group',
			members: [{ id: MEMBER, isActive: false, isArchived: true, billRateValue: 900 }]
		});

		expect(await linkedTo(pivot)).toEqual([MEMBER]);
		expect(await storedMember()).toEqual({ isActive: true, isArchived: false, billRateValue: 50 });
	});

	it.each(CASES)('$orm: creating a $group links the employees it names and writes none of them', async (one) => {
		const { orm: ormType, service, pivot } = one;

		await build(service, ormType).create({
			name: 'Group',
			members: [{ id: MEMBER, isActive: false, isArchived: true, billRateValue: 900 }],
			...scope
		});

		expect(await linkedTo(pivot)).toEqual([MEMBER]);
		expect(await storedMember()).toEqual({ isActive: true, isArchived: false, billRateValue: 50 });
	});

	it.each(CASES)('CONTROL, $orm: a $group saved without members keeps the ones it has', async (one) => {
		const { orm: ormType, service, pivot } = one;
		const created = await build(service, ormType).create({ name: 'Group', members: [{ id: MEMBER }], ...scope });

		await build(service, ormType).create({ id: created.id, name: 'Renamed group' });

		expect(await linkedTo(pivot)).toEqual([MEMBER]);
	});

	// On MikroORM the service alone unlinks nobody: the update handler reads the linked members first.
	it.each(GROUPS)('CONTROL, typeorm: a $group saved with no member unlinks the ones it had', async (one) => {
		const { service, pivot } = one;
		const created = await build(service, 'typeorm').create({ name: 'Group', members: [{ id: MEMBER }], ...scope });

		await build(service, 'typeorm').create({ id: created.id, members: [] });

		expect(await linkedTo(pivot)).toEqual([]);
	});
});
