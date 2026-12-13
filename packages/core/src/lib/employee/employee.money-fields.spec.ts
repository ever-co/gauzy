/**
 * 🛑 This import must stay FIRST: the entity graph has to finish initializing before the controller and the resolver
 * import through the validators (see employee.resolver.spec.ts).
 */
import '../core/entities/internal';

import { ID, IPagination, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { WorkingEmployeeGetCommand } from './commands';
import { EMPLOYEE_MONEY_KEYS } from './employee-money';
import { EmployeeController } from './employee.controller';
import { Employee } from './employee.entity';
import { EmployeeResolver } from './employee.resolver';

/**
 * The employee reads answer the money fields of an employee (billing rates, and the income, expense and bonus
 * averages) for the caller's own record, and for every record to a caller holding ORG_EMPLOYEES_EDIT or
 * CHANGE_SELECTED_EMPLOYEE. Everything else in a record is answered as before, so the pickers keep their names,
 * pictures and flags. The callers below carry their role's real default grants.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const OWN = '00000000-0000-4000-8000-000000000010';
const COWORKER = '00000000-0000-4000-8000-000000000020';

const MONEY = {
	billRateValue: 80,
	billRateCurrency: 'USD',
	minimumBillingRate: 60,
	averageIncome: 5000,
	averageExpenses: 1200,
	averageBonus: 300
};

/** What a picker reads of a record, and what every caller keeps. */
function basicsOf(id: ID, name: string) {
	return {
		id,
		organizationId: ORGANIZATION,
		userId: `user-${name}`,
		short_description: 'Engineer',
		isActive: true,
		isAway: false,
		isOnline: true,
		isTrackingEnabled: true,
		user: { id: `user-${name}`, firstName: name, lastName: 'Doe', imageUrl: `https://example.test/${name}.png` }
	};
}

type Shape = 'entity' | 'plain';

/** A record as a read answers it: an entity under TypeORM, a serialized plain object under MikroORM. */
function record(id: ID, name: string, shape: Shape): object {
	const fields = { ...basicsOf(id, name), ...MONEY };
	return shape === 'entity' ? Object.assign(new Employee(), fields) : fields;
}

function page(shape: Shape = 'entity'): IPagination<any> {
	return { items: [record(OWN, 'own', shape), record(COWORKER, 'coworker', shape)], total: 2 };
}

/** A role's default grants, as a new tenant is provisioned with them. */
function defaultsOf(role: RolesEnum): PermissionsEnum[] {
	return DEFAULT_ROLE_PERMISSIONS.find((entry) => entry.role === role)?.defaultEnabledPermissions ?? [];
}

/** The caller: their own employee record, and their role's default grants plus any the tenant added. */
function signIn(role: RolesEnum, added: PermissionsEnum[] = []): void {
	const user = {
		id: 'user-own',
		tenantId: TENANT,
		employeeId: OWN,
		role: { name: role, tenantId: TENANT },
		permissions: [...defaultsOf(role), ...added]
	};
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user as never);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
}

function surfaces(shape: Shape = 'entity') {
	const employeeService = {
		findAll: jest.fn(async () => page(shape)),
		pagination: jest.fn(async () => page(shape)),
		countBy: jest.fn(async () => 2)
	};
	const commandBus = {
		execute: jest.fn(async (command: any) => {
			if (command instanceof WorkingEmployeeGetCommand) {
				return page(shape);
			}
			const id = command.input.where.id;
			return record(id, id === OWN ? 'own' : 'coworker', shape);
		})
	};
	const membership = { checkOrganizationExistence: jest.fn(async () => true), defaultMessage: () => '' };
	return {
		employeeService,
		controller: new EmployeeController(
			employeeService as never,
			commandBus as never,
			{} as never,
			membership as never
		),
		resolver: new EmployeeResolver(employeeService as never, commandBus as never, {} as never)
	};
}

const workingInput = {
	findInput: {
		organizationId: ORGANIZATION,
		forRange: { startDate: '2026-12-01', endDate: '2026-12-31' },
		withUser: true
	}
};

/** Every list read, REST and GraphQL, answering the caller's own record and a coworker's. */
const LISTS: ReadonlyArray<[string, (shape?: Shape) => Promise<any[]>]> = [
	[
		'GET /employee/working',
		async (shape) => (await surfaces(shape).controller.findAllWorkingEmployees(workingInput)).items
	],
	['GET /employee', async (shape) => (await surfaces(shape).controller.findAll({} as never)).items],
	['GET /employee/pagination', async (shape) => (await surfaces(shape).controller.pagination({} as never)).items],
	[
		'GraphQL workingEmployees',
		async (shape) => (await surfaces(shape).resolver.workingEmployees(ORGANIZATION)).nodes as any[]
	],
	['GraphQL employees', async (shape) => (await surfaces(shape).resolver.employees()).nodes as any[]]
];

const byId = (rows: any[], id: ID) => rows.find((row) => row.id === id);

function expectNoMoney(row: Record<string, unknown>): void {
	for (const key of EMPLOYEE_MONEY_KEYS) {
		expect(row).not.toHaveProperty(key);
	}
}

/** The callers who read their own money fields only. */
const OWN_ONLY: ReadonlyArray<[string, RolesEnum, PermissionsEnum[]]> = [
	['EMPLOYEE', RolesEnum.EMPLOYEE, []],
	['MANAGER', RolesEnum.MANAGER, []],
	[
		'MANAGER granted the employee list and the employee picker',
		RolesEnum.MANAGER,
		[PermissionsEnum.ORG_EMPLOYEES_VIEW, PermissionsEnum.SELECT_EMPLOYEE]
	],
	['DATA_ENTRY', RolesEnum.DATA_ENTRY, []]
];

/** The callers who read every employee's money fields. */
const EVERYONE: ReadonlyArray<[string, RolesEnum, PermissionsEnum[]]> = [
	['SUPER_ADMIN', RolesEnum.SUPER_ADMIN, []],
	['ADMIN', RolesEnum.ADMIN, []]
];

afterEach(() => jest.restoreAllMocks());

describe('the default grants the rule rests on', () => {
	it('lets every EMPLOYEE read the working list, which every picker reads', () => {
		expect(defaultsOf(RolesEnum.EMPLOYEE)).toContain(PermissionsEnum.SELECT_EMPLOYEE);
	});

	it.each(EVERYONE)('gives %s both grants that read every employee’s money', (_name, role) => {
		expect(defaultsOf(role)).toEqual(
			expect.arrayContaining([PermissionsEnum.ORG_EMPLOYEES_EDIT, PermissionsEnum.CHANGE_SELECTED_EMPLOYEE])
		);
	});

	it.each(OWN_ONLY)('gives %s neither of them', (_name, role, added) => {
		const granted = [...defaultsOf(role), ...added];
		expect(granted).not.toContain(PermissionsEnum.ORG_EMPLOYEES_EDIT);
		expect(granted).not.toContain(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
	});
});

describe.each(OWN_ONLY)('a caller with the defaults of %s', (_name, role, added) => {
	beforeEach(() => signIn(role, added));

	it.each(LISTS)('%s answers no coworker’s money fields, and the rest of the record', async (_list, read) => {
		const rows = await read();

		const coworker = byId(rows, COWORKER);
		expectNoMoney(coworker);
		expect(coworker).toEqual(expect.objectContaining(basicsOf(COWORKER, 'coworker')));
	});

	it.each(LISTS)('%s answers their own money fields', async (_list, read) => {
		const rows = await read();

		expect(byId(rows, OWN)).toEqual(expect.objectContaining({ ...basicsOf(OWN, 'own'), ...MONEY }));
	});

	it('answers the same from a MikroORM read, whose records are plain objects', async () => {
		const [, read] = LISTS[0];
		const rows = await read('plain');

		expectNoMoney(byId(rows, COWORKER));
		expect(byId(rows, OWN)).toEqual(expect.objectContaining(MONEY));
	});

	it('keeps the class of an entity that lost its money fields', async () => {
		const [, read] = LISTS[0];
		const rows = await read('entity');

		expect(byId(rows, COWORKER)).toBeInstanceOf(Employee);
	});

	it('treats a record read without its id as a coworker’s', async () => {
		const { controller, employeeService } = surfaces();
		employeeService.findAll.mockResolvedValue({ items: [{ ...MONEY, userId: 'user-own' }], total: 1 });

		const { items } = await controller.findAll({} as never);

		expectNoMoney(items[0] as never);
	});

	it('drops the money fields from the filter and the sort of the employee lists', async () => {
		const { controller, employeeService } = surfaces();
		const query = {
			where: { isActive: true, averageIncome: 5000, billRateValue: 80 },
			order: { averageIncome: 'DESC', isTrackingEnabled: 'ASC' }
		};

		await controller.findAll(query as never);
		await controller.pagination(query as never);

		const [listOptions] = employeeService.findAll.mock.calls[0] as any[];
		expect(listOptions.where).not.toHaveProperty('averageIncome');
		expect(listOptions.where).not.toHaveProperty('billRateValue');
		expect(listOptions.where).toEqual(expect.objectContaining({ isActive: true }));
		expect(listOptions.order).toEqual({ isTrackingEnabled: 'ASC' });

		const [pageOptions] = employeeService.pagination.mock.calls[0] as any[];
		expect(pageOptions.where).toEqual({ isActive: true });
		expect(pageOptions.order).toEqual({ isTrackingEnabled: 'ASC' });
	});

	it('drops the money fields from the criteria of the employee count', async () => {
		const { controller, employeeService } = surfaces();

		await controller.getCount({ organizationId: ORGANIZATION, billRateValue: 80 } as never);

		expect(employeeService.countBy).toHaveBeenCalledWith({ organizationId: ORGANIZATION, kind: 'human' });
	});

	it('filters the GraphQL working list on what the caller sees, not on a coworker’s amount', async () => {
		const { resolver } = surfaces();

		const connection = await resolver.workingEmployees(ORGANIZATION, undefined, undefined, {
			averageIncome: { gt: '0' }
		} as never);

		expect(connection.nodes.map((node: any) => node.id)).toEqual([OWN]);
	});

	it('answers their own record, money fields included, to GET /employee/:id and GraphQL employee', async () => {
		const { controller, resolver } = surfaces();

		const rest = await controller.findById(COWORKER, {} as never);
		const graph = await resolver.employee(COWORKER);

		for (const answer of [rest, graph]) {
			expect(answer).toEqual(expect.objectContaining({ id: OWN, ...MONEY }));
		}
	});
});

describe.each(EVERYONE)('a caller with the defaults of %s', (_name, role, added) => {
	beforeEach(() => signIn(role, added));

	it.each(LISTS)('%s answers every employee’s money fields', async (_list, read) => {
		const rows = await read();

		expect(byId(rows, OWN)).toEqual(expect.objectContaining(MONEY));
		expect(byId(rows, COWORKER)).toEqual(expect.objectContaining({ ...basicsOf(COWORKER, 'coworker'), ...MONEY }));
	});

	it('answers a coworker’s money fields to GET /employee/:id and GraphQL employee', async () => {
		const { controller, resolver } = surfaces();

		const rest = await controller.findById(COWORKER, {} as never);
		const graph = await resolver.employee(COWORKER);

		for (const answer of [rest, graph]) {
			expect(answer).toEqual(expect.objectContaining({ id: COWORKER, ...MONEY }));
		}
	});

	it('keeps the money fields in the filter, the sort and the count', async () => {
		const { controller, employeeService } = surfaces();
		const query = { where: { averageIncome: 5000 }, order: { averageIncome: 'DESC' } };

		await controller.pagination(query as never);
		await controller.getCount({ organizationId: ORGANIZATION, billRateValue: 80 } as never);

		const [pageOptions] = employeeService.pagination.mock.calls[0] as any[];
		expect(pageOptions.where).toEqual({ averageIncome: 5000 });
		expect(pageOptions.order).toEqual({ averageIncome: 'DESC' });
		expect(employeeService.countBy).toHaveBeenCalledWith({
			organizationId: ORGANIZATION,
			billRateValue: 80,
			kind: 'human'
		});
	});
});
