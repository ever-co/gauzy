/**
 * The sign-in facts reader on MikroORM, over the kernel's own CRUD base and an in-memory better-sqlite3 store.
 *
 * The platform maps a relation id (`employee.userId`) as a `persist: false` mirror of its relation on MikroORM: a load
 * that names the mirror in its fields leaves it unset, so the reader must load the rows whole. `@gauzy/core` is the
 * CRUD base and stand-ins for the services the reader is typed with: its barrel boots the whole application.
 */
jest.mock('@gauzy/core', () => ({
	CrudService: jest.requireActual('@gauzy/core/src/lib/core/crud/crud.service').CrudService,
	MikroOrmBaseEntityRepository: jest.requireActual(
		'@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'
	).MikroOrmBaseEntityRepository,
	UserService: class UserService {},
	EmployeeService: class EmployeeService {},
	InviteService: class InviteService {}
}));

import { EntityCaseNamingStrategy, EntitySchema, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import { EmployeeKindEnum } from '@gauzy/contracts';
import { CrudService, MikroOrmBaseEntityRepository } from '@gauzy/core';
import { AdminUserFactsReader } from './admin-user-facts.reader';

const MARIE = 'user-marie';
const ROBOT = 'user-robot';
const RETIRED_ROBOT = 'user-retired-robot';

class SpecUser {
	id!: string;
	firstName?: string;
	lastName?: string;
}

class SpecEmployee {
	id!: string;
	kind!: string;
	user?: unknown;
	userId?: string;
	deletedAt?: Date;
}

const SCHEMAS = [
	new EntitySchema<SpecUser>({
		class: SpecUser,
		tableName: 'user',
		properties: {
			id: { type: 'string', primary: true },
			firstName: { type: 'string', nullable: true },
			lastName: { type: 'string', nullable: true }
		}
	}),
	new EntitySchema<SpecEmployee>({
		class: SpecEmployee,
		tableName: 'employee',
		// Soft-deleted rows are left out unless a read asks for them, as the platform maps a soft-deletable entity.
		filters: { [SOFT_DELETABLE_FILTER]: { name: SOFT_DELETABLE_FILTER, cond: { deletedAt: null }, default: true } },
		properties: {
			id: { type: 'string', primary: true },
			kind: { type: 'string' },
			user: { kind: 'm:1', entity: () => SpecUser, joinColumn: 'userId', nullable: true } as never,
			userId: { type: 'string', persist: false, nullable: true },
			deletedAt: { type: 'Date', nullable: true }
		}
	})
];

/** A store read through the kernel's CRUD base, as the core employee service reads its table. */
class SpecEmployeeStore extends CrudService<SpecEmployee> {}

describe('AdminUserFactsReader on MikroORM', () => {
	let orm: MikroORM;
	let employees: SpecEmployeeStore;

	beforeAll(async () => {
		orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: SCHEMAS,
			namingStrategy: EntityCaseNamingStrategy,
			allowGlobalContext: true
		});
		await orm.schema.createSchema();
		const connection = orm.em.getConnection();
		await connection.execute(
			`INSERT INTO "user" (id, firstName) VALUES ('${MARIE}', 'Marie'), ('${ROBOT}', 'Ledger'), ('${RETIRED_ROBOT}', 'Archivist')`
		);
		await connection.execute(
			`INSERT INTO employee (id, kind, userId) VALUES ('e-marie', '${EmployeeKindEnum.HUMAN}', '${MARIE}'), ` +
				`('e-robot', '${EmployeeKindEnum.AGENT}', '${ROBOT}')`
		);
		await connection.execute(
			`INSERT INTO employee (id, kind, userId, deletedAt) VALUES ('e-retired', '${EmployeeKindEnum.AGENT}', '${RETIRED_ROBOT}', '2026-11-01 00:00:00')`
		);
		const repository = new MikroOrmBaseEntityRepository(orm.em.fork() as never, SpecEmployee);
		employees = new SpecEmployeeStore({} as never, repository as never);
	});

	afterAll(async () => {
		await orm?.close(true);
	});

	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue('mikro-orm' as never);
	});

	afterEach(() => jest.restoreAllMocks());

	it('finds the user of an agent employee by the id its relation holds', async () => {
		const reader = new AdminUserFactsReader({} as never, employees as never, {} as never);

		const agents = await reader.agentUserIds([MARIE, ROBOT]);

		expect(agents).toEqual([ROBOT]);
	});

	it('counts the user of a retired agent employee as an agent, as the user statistics do', async () => {
		const reader = new AdminUserFactsReader({} as never, employees as never, {} as never);

		const agents = await reader.agentUserIds([MARIE, ROBOT, RETIRED_ROBOT]);

		expect(agents.sort()).toEqual([RETIRED_ROBOT, ROBOT].sort());
	});

	it('reads 1,200 users in three reads and answers the agents of all of them once', async () => {
		const find = jest.spyOn(employees, 'find');
		const reader = new AdminUserFactsReader({} as never, employees as never, {} as never);
		const ids = Array.from({ length: 1200 }, (_, index) => `user-absent-${index}`);
		ids[0] = MARIE;
		ids[499] = ROBOT;
		ids[1199] = RETIRED_ROBOT;

		const agents = await reader.agentUserIds(ids);

		expect(find).toHaveBeenCalledTimes(3);
		expect(agents).toEqual([ROBOT, RETIRED_ROBOT]);
	});
});
