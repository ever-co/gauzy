/**
 * 🛑 This import must stay FIRST: the entity graph has to finish initializing before the entities below are used.
 */
import '../core/entities/internal';

import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { Public } from '@gauzy/common';
import { ID, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { OrganizationTeamEmployee } from '../organization-team-employee/organization-team-employee.entity';
import { OrganizationTeam } from '../organization-team/organization-team.entity';
import { DEFAULT_ROLE_PERMISSIONS } from '../role-permission/default-role-permissions';
import { TimeLog } from '../time-tracking/time-log/time-log.entity';
import { EMPLOYEE_MONEY_KEYS, mayReadMoneyOf, mayReadMoneyOfLogEmployee } from './employee-money';
import { EmployeeMoneyInterceptor } from './employee-money.interceptor';
import { Employee } from './employee.entity';

/**
 * Every route answers the money fields of an employee (billing rates, and the income, expense and bonus averages)
 * for the caller's own record, and for every record to a caller holding ORG_EMPLOYEES_EDIT or
 * CHANGE_SELECTED_EMPLOYEE, whatever record it reaches the employee through: a time log, a team's members, a report
 * line. Everything else is answered as before. The callers below carry their role's real default grants.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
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

/** A whole employee row, as a relation loads it. */
function employee(id: ID, name: string): Employee {
	return Object.assign(new Employee(), {
		id,
		userId: `user-${name}`,
		isActive: true,
		isAway: false,
		isOnline: true,
		employeeLevel: 'Senior',
		isJobSearchActive: false,
		...MONEY,
		user: { id: `user-${name}`, firstName: name, lastName: 'Doe' }
	});
}

/** The few columns of an employee the time-log reports select: its id, its user and its billing rate. */
function reportEmployee(id: ID, name: string): Employee {
	return Object.assign(new Employee(), {
		id,
		userId: `user-${name}`,
		isAway: false,
		isOnline: true,
		billRateValue: MONEY.billRateValue,
		billRateCurrency: MONEY.billRateCurrency,
		user: { id: `user-${name}`, firstName: name, lastName: 'Doe', imageUrl: null }
	});
}

function timeLog(id: ID, employeeOfLog: Employee): TimeLog {
	return Object.assign(new TimeLog(), {
		id,
		employeeId: employeeOfLog.id,
		billRateValue: 95,
		billRateCurrency: 'EUR',
		employee: employeeOfLog
	});
}

/** A team read with its members' employees (`GET /organization-team?relations[]=members.employee`). */
function teamWithMembers(): OrganizationTeam {
	const memberOf = (id: ID, of: Employee) =>
		Object.assign(new OrganizationTeamEmployee(), { id, employeeId: of.id, isManager: false, employee: of });
	return Object.assign(new OrganizationTeam(), {
		id: 'team-1',
		name: 'Core',
		members: [memberOf('member-1', employee(OWN, 'own')), memberOf('member-2', employee(COWORKER, 'coworker'))]
	});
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

class AnyController {
	read(): void {}
}

/** The execution context of a route of {@link AnyController}, marked public when asked. */
function contextOf(isPublic = false): ExecutionContext {
	const handler = function read(): void {};
	if (isPublic) {
		Public()(handler);
	}
	return {
		getType: () => 'http',
		getHandler: () => handler,
		getClass: () => AnyController
	} as unknown as ExecutionContext;
}

async function answer(response: unknown, context = contextOf()): Promise<any> {
	const next: CallHandler = { handle: () => of(response) };
	return await lastValueFrom(new EmployeeMoneyInterceptor().intercept(context, next));
}

function moneyOf(record: object): Record<string, unknown> {
	return Object.fromEntries(EMPLOYEE_MONEY_KEYS.filter((key) => key in record).map((key) => [key, record[key]]));
}

afterEach(() => jest.restoreAllMocks());

describe('EmployeeMoneyInterceptor', () => {
	describe('a caller who does not see every employee money figure (EMPLOYEE defaults)', () => {
		beforeEach(() => signIn(RolesEnum.EMPLOYEE));

		it("leaves a coworker's money out of the time logs that load their employee, and keeps each log's own rate", async () => {
			const logs = [
				timeLog('log-own', employee(OWN, 'own')),
				timeLog('log-coworker', employee(COWORKER, 'coworker'))
			];

			const [ownLog, coworkerLog] = await answer({ items: logs, total: 2 }).then((page) => page.items);

			expect(moneyOf(ownLog.employee)).toEqual(MONEY);
			expect(moneyOf(coworkerLog.employee)).toEqual({});
			expect(coworkerLog.employee).toMatchObject({
				id: COWORKER,
				isActive: true,
				user: { firstName: 'coworker' }
			});
			expect(coworkerLog).toMatchObject({ billRateValue: 95, billRateCurrency: 'EUR' });
			expect(coworkerLog).toBeInstanceOf(TimeLog);
			expect(coworkerLog.employee).toBeInstanceOf(Employee);
		});

		it("leaves a coworker's money out of a team's members", async () => {
			const team = await answer([teamWithMembers()]).then((teams) => teams[0]);

			expect(moneyOf(team.members[0].employee)).toEqual(MONEY);
			expect(moneyOf(team.members[1].employee)).toEqual({});
			expect(team.members[1]).toMatchObject({ id: 'member-2', employee: { id: COWORKER } });
		});

		it("leaves a coworker's rate out of a time-log report line, which selects only some employee columns", async () => {
			const lines = [
				{
					date: '2026-12-01',
					employees: [{ employee: reportEmployee(OWN, 'own'), amount: 160, duration: 7200 }]
				},
				{
					date: '2026-12-01',
					employees: [{ employee: reportEmployee(COWORKER, 'coworker'), amount: 240, duration: 10800 }]
				}
			];

			const [ownDay, coworkerDay] = await answer(lines);

			expect(moneyOf(ownDay.employees[0].employee)).toEqual({ billRateValue: 80, billRateCurrency: 'USD' });
			expect(moneyOf(coworkerDay.employees[0].employee)).toEqual({});
			expect(coworkerDay.employees[0]).toMatchObject({
				amount: 240,
				duration: 10800,
				employee: { id: COWORKER }
			});
		});

		it('leaves the money out of an employee spread into a plain object, and of the coworkers its relations reach', async () => {
			// The job statistics route answers each employee as `{ ...employee, ...statistics }`
			const own = { ...employee(OWN, 'own'), availableJobs: 3, teams: [teamWithMembers()] };
			const coworker = { ...employee(COWORKER, 'coworker'), availableJobs: 1 };

			const { items } = await answer({ items: [own, coworker], total: 2 });

			expect(moneyOf(items[0])).toEqual(MONEY);
			expect(moneyOf(items[0].teams[0].members[1].employee)).toEqual({});
			expect(moneyOf(items[1])).toEqual({});
			expect(items[1]).toMatchObject({ id: COWORKER, availableJobs: 1 });
		});

		it("leaves the money out of a record read without its id, which cannot be told for the caller's own", async () => {
			const withoutId = Object.assign(new Employee(), { isAway: false, ...MONEY });

			const [log] = await answer([Object.assign(new TimeLog(), { id: 'log-1', employee: withoutId })]);

			expect(moneyOf(log.employee)).toEqual({});
		});

		it('leaves the read records as they are, and answers a body without any other money untouched', async () => {
			const coworkerLog = timeLog('log-coworker', employee(COWORKER, 'coworker'));
			const ownOnly = [timeLog('log-own', employee(OWN, 'own'))];

			await answer([coworkerLog]);

			expect(moneyOf(coworkerLog.employee)).toEqual(MONEY);
			await expect(answer(ownOnly)).resolves.toBe(ownOnly);
		});

		it('answers a reference that loops back on itself', async () => {
			const coworker = employee(COWORKER, 'coworker') as any;
			coworker.user.employee = coworker;

			const answered = await answer({ employee: coworker });

			expect(moneyOf(answered.employee)).toEqual({});
			expect(answered.employee.user.employee).toBe(answered.employee);
		});

		it('answers a public route as it built it: it chooses itself what an employee shows', async () => {
			const team = teamWithMembers();

			await expect(answer(team, contextOf(true))).resolves.toBe(team);
		});
	});

	describe.each([
		['an ADMIN', RolesEnum.ADMIN, []],
		['an EMPLOYEE granted ORG_EMPLOYEES_EDIT', RolesEnum.EMPLOYEE, [PermissionsEnum.ORG_EMPLOYEES_EDIT]],
		['an EMPLOYEE granted CHANGE_SELECTED_EMPLOYEE', RolesEnum.EMPLOYEE, [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE]]
	])('%s', (_label, role: RolesEnum, added: PermissionsEnum[]) => {
		beforeEach(() => signIn(role, added));

		it('reads every employee money figure, through any record', async () => {
			const team = teamWithMembers();
			const logs = [timeLog('log-coworker', employee(COWORKER, 'coworker'))];

			await expect(answer(team)).resolves.toBe(team);
			await expect(answer(logs)).resolves.toBe(logs);
			expect(moneyOf(team.members[1].employee)).toEqual(MONEY);
		});
	});
});

describe('mayReadMoneyOf', () => {
	it("answers an EMPLOYEE for their own employee only, by the log's employee id or its loaded employee", () => {
		signIn(RolesEnum.EMPLOYEE);

		expect(mayReadMoneyOf(OWN)).toBe(true);
		expect(mayReadMoneyOf(OWN.toUpperCase())).toBe(true);
		expect(mayReadMoneyOf(COWORKER)).toBe(false);
		expect(mayReadMoneyOf(null)).toBe(false);
		expect(mayReadMoneyOfLogEmployee({ employeeId: OWN })).toBe(true);
		expect(mayReadMoneyOfLogEmployee({ employee: { id: COWORKER } })).toBe(false);
	});

	it.each([PermissionsEnum.ORG_EMPLOYEES_EDIT, PermissionsEnum.CHANGE_SELECTED_EMPLOYEE])(
		'answers a holder of %s for every employee',
		(permission) => {
			signIn(RolesEnum.EMPLOYEE, [permission]);

			expect(mayReadMoneyOf(COWORKER)).toBe(true);
			expect(mayReadMoneyOfLogEmployee({ employeeId: COWORKER })).toBe(true);
		}
	);
});
