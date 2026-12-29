import { Collection, EntitySchema, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { FieldAccessMode, IFieldAccessPolicy } from '@gauzy/contracts';
import { Exclude } from 'class-transformer';
import { RequestContext } from '../core/context/request-context';
import { bindFieldAccessPolicy, releaseFieldAccessPolicy } from './field-access-policy';
import { FieldVisibility } from './field-visibility.service';

/**
 * A mask on a record MikroORM manages.
 *
 * The properties of a managed entity are accessors that write to its unit of work, so a mask set on the entity would
 * reach the database at the next flush of the request. It is set on a copy, and this proves it on a real unit of work.
 */
class Department {
	id: string;
	name: string;
	people = new Collection<Employee>(this);
}

class Employee {
	id: string;
	email: string;
	salary: number;
	department?: Department;

	/** Never part of a response, whoever asks. */
	@Exclude({ toPlainOnly: true })
	pin: string;
}

const DepartmentSchema = new EntitySchema<Department>({
	class: Department,
	properties: {
		id: { type: 'string', primary: true },
		name: { type: 'string' },
		people: { kind: '1:m', entity: () => Employee, mappedBy: 'department' }
	}
});

const EmployeeSchema = new EntitySchema<Employee>({
	class: Employee,
	properties: {
		id: { type: 'string', primary: true },
		email: { type: 'string' },
		salary: { type: 'integer' },
		pin: { type: 'string' },
		department: { kind: 'm:1', entity: () => Department, nullable: true, inversedBy: 'people' }
	}
});

describe('a field access policy and the entities MikroORM manages', () => {
	let orm: MikroORM<BetterSqliteDriver>;

	const asked: unknown[] = [];
	const policy: IFieldAccessPolicy = {
		decide: async (recordType, _fields, _viewer, record) => {
			asked.push(record);
			return recordType === 'Employee'
				? { email: { mode: FieldAccessMode.MASKED, maskKeep: null }, salary: { mode: FieldAccessMode.HIDDEN } }
				: {};
		}
	};

	beforeAll(async () => {
		orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: [DepartmentSchema, EmployeeSchema],
			allowGlobalContext: false
		});
		await orm.schema.createSchema();
		const connection = orm.em.getConnection();
		await connection.execute("INSERT INTO department (id, name) VALUES ('d1', 'Sales')");
		await connection.execute(
			"INSERT INTO employee (id, email, salary, pin, department_id) VALUES ('e1', 'jane@example.com', 4200, '1234', 'd1')"
		);
	});

	afterAll(async () => {
		await orm?.close(true);
	});

	beforeEach(() => {
		bindFieldAccessPolicy(policy);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1', tenantId: 'tenant-1' } as any);
		jest.spyOn(RequestContext, 'currentPermissions').mockReturnValue([]);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(null);
		jest.spyOn(RequestContext, 'currentToken').mockReturnValue(null);
	});

	afterEach(() => {
		releaseFieldAccessPolicy(policy);
		jest.restoreAllMocks();
	});

	const stored = async () => {
		const [row] = await orm.em.getConnection().execute('SELECT email, salary FROM employee');
		return row;
	};

	it('masks and hides in the response, and stores neither', async () => {
		const em = orm.em.fork();
		const employee = await em.findOneOrFail(Employee, 'e1');

		const served = await new FieldVisibility().projectResponse({ items: [employee], total: 1 });

		expect(JSON.parse(JSON.stringify(served))).toEqual({
			items: [{ id: 'e1', email: '****', department: 'd1' }],
			total: 1
		});
		expect(employee).toMatchObject({ email: 'jane@example.com', salary: 4200 });

		em.getUnitOfWork().computeChangeSets();
		expect(em.getUnitOfWork().getChangeSets()).toEqual([]);
		await em.flush();
		await expect(stored()).resolves.toEqual({ email: 'jane@example.com', salary: 4200 });
	});

	it('reaches the entities of a loaded collection', async () => {
		const em = orm.em.fork();
		const department = await em.findOneOrFail(Department, 'd1', { populate: ['people'] });

		const before = JSON.parse(JSON.stringify(department));
		const served = await new FieldVisibility().projectResponse([department]);

		// What it serves is what MikroORM serves, the reference back to the department included.
		expect(before.people).toEqual([
			{ id: 'e1', email: 'jane@example.com', salary: 4200, pin: '1234', department: before.people[0].department }
		]);
		expect(JSON.parse(JSON.stringify(served))).toEqual([
			{ ...before, people: [{ id: 'e1', email: '****', department: before.people[0].department }] }
		]);
		expect(department.people.getItems()[0].email).toBe('jane@example.com');

		await em.flush();
		await expect(stored()).resolves.toEqual({ email: 'jane@example.com', salary: 4200 });
	});

	it('leaves out what a class excludes from every response, although the mask is on a plain object', async () => {
		const em = orm.em.fork();
		const employee = await em.findOneOrFail(Employee, 'e1');
		const department = await em.findOneOrFail(Department, 'd1', { populate: ['people'] });
		const visibility = new FieldVisibility();

		expect(await visibility.projectResponse(employee)).toMatchObject({ email: '****' });
		expect(await visibility.projectResponse(employee)).not.toHaveProperty('pin');
		const [served] = (await visibility.projectResponse([department])) as unknown as { people: object[] }[];
		expect(served.people).toHaveLength(1);
		expect(served.people[0]).not.toHaveProperty('pin');

		expect(employee.pin).toBe('1234');
		await em.flush();
		await expect(orm.em.getConnection().execute('SELECT pin FROM employee')).resolves.toEqual([{ pin: '1234' }]);
	});

	it('asks about the entity itself, and projects one row by hand the same way', async () => {
		const em = orm.em.fork();
		const employee = await em.findOneOrFail(Employee, 'e1');
		asked.length = 0;

		const projected = await new FieldVisibility().project(employee);

		expect(asked).toEqual([employee]);
		expect(asked[0]).toBe(employee);
		expect(projected).toEqual({ id: 'e1', email: '****', department: 'd1' });
		expect(employee.email).toBe('jane@example.com');
	});

	it('leaves a collection alone that was not loaded', async () => {
		const em = orm.em.fork();
		const department = await em.findOneOrFail(Department, 'd1');

		const served = await new FieldVisibility().projectResponse(department);

		expect(served).toBe(department);
		expect(department.people.isInitialized()).toBe(false);
	});
});
