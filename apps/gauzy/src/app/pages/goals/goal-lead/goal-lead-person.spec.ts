import { IEmployee, IOrganization, IOrganizationTeam, ITimeLog, RolesEnum } from '@gauzy/contracts';
import { goalLeadPerson, managesInTeams } from './goal-lead-person';

const lead = { id: 'lead', user: { name: 'Lead Name', email: 'lead@example.com' }, isOnline: true } as IEmployee;
const organization = { defaultStartTime: '09:00', defaultEndTime: '17:00' } as IOrganization;
const access = { canViewDetails: true, canViewProfile: true, canMessage: true };
const log = (values: object) => ({ employeeId: 'lead', duration: 3600, timeSlots: [], ...values } as ITimeLog);
const team = (id: string, isManager = false) =>
	({ id, name: `Team ${id}`, members: [{ employeeId: 'lead', isManager }] } as unknown as IOrganizationTeam);

describe('goalLeadPerson', () => {
	it('leaves the day off until the logs are read', () => {
		const person = goalLeadPerson(lead, { logs: null, teams: [] }, access, organization);
		expect(person).toMatchObject({ name: 'Lead Name', presence: 'online', teamName: null, day: null });
	});

	it("sums the lead's own logs against the organization's working day", () => {
		const logs = [
			log({ taskId: 'a', startedAt: '2026-12-01T08:00:00Z', timeSlots: [{ id: 's1', overall: 300, duration: 600 }] }),
			log({ taskId: 'b', startedAt: '2026-12-01T10:00:00Z', task: { title: 'Later' }, project: { name: 'P' } }),
			log({ employeeId: 'other', taskId: 'c', startedAt: '2026-12-01T12:00:00Z' })
		];
		const { day } = goalLeadPerson(lead, { logs, teams: [] }, access, organization);
		expect(day).toEqual({
			duration: 7200,
			activity: 50,
			tasksCount: 2,
			workPeriod: 28800,
			workdayShare: 25,
			task: { title: 'Later', projectName: 'P' }
		});
	});

	it('shows the running task and presence over a later start', () => {
		const logs = [
			log({ taskId: 'a', startedAt: '2026-12-01T08:00:00Z', isRunning: true, task: { title: 'Running' } }),
			log({ taskId: 'b', startedAt: '2026-12-01T10:00:00Z', task: { title: 'Stopped' } })
		];
		const person = goalLeadPerson(lead, { logs, teams: [] }, access, organization);
		expect(person.presence).toBe('tracking');
		expect(person.day.task.title).toBe('Running');
	});

	it("names the team with most of the lead's day, with their role in it, and skips teams they are not on", () => {
		const others = { id: 'x', name: 'Team x', members: [{ employeeId: 'other' }] } as unknown as IOrganizationTeam;
		const teams = [others, team('1'), team('2', true)];
		expect(goalLeadPerson(lead, { logs: [], teams }, access, organization)).toMatchObject({
			teamName: 'Team 1',
			isManager: false
		});
		// Time on both teams: the larger total wins, over the first team and over the team of the latest log.
		const logs = [
			log({ organizationTeamId: '1', duration: 600, startedAt: '2026-12-01T08:00:00Z' }),
			log({ organizationTeamId: '2', duration: 3600, startedAt: '2026-12-01T09:00:00Z' }),
			log({ organizationTeamId: '1', duration: 1200, startedAt: '2026-12-01T11:00:00Z' })
		];
		expect(goalLeadPerson(lead, { logs, teams }, access, organization)).toMatchObject({
			teamName: 'Team 2',
			isManager: true
		});
		const moreOnTeam1 = [...logs, log({ organizationTeamId: '1', duration: 2400 })];
		expect(goalLeadPerson(lead, { logs: moreOnTeam1, teams }, access, organization)).toMatchObject({
			teamName: 'Team 1',
			isManager: false
		});
	});

	it('takes the Manager role for a manager without the membership flag', () => {
		const teams = [
			{ id: '1', name: 'Team 1', members: [{ employeeId: 'lead', role: { name: RolesEnum.MANAGER } }] }
		] as unknown as IOrganizationTeam[];
		expect(goalLeadPerson(lead, { logs: [], teams }, access, organization).isManager).toBe(true);
	});

	it('counts a whole day when the organization has no working hours', () => {
		const { day } = goalLeadPerson(lead, { logs: [log({})], teams: [] }, access, {} as IOrganization);
		expect(day.workPeriod).toBe(86400);
	});

	it('counts an overnight schedule into the next day', () => {
		const overnight = { defaultStartTime: '22:00', defaultEndTime: '06:00' } as IOrganization;
		const { day } = goalLeadPerson(lead, { logs: [log({ duration: 7200 })], teams: [] }, access, overnight);
		expect(day).toMatchObject({ workPeriod: 28800, workdayShare: 25 });
	});
});

describe('managesInTeams', () => {
	const manager = { employeeId: 'manager', isManager: true };
	const member = { employeeId: 'lead' };
	const teamOf = (...members: object[]) => ({ id: '1', members }) as unknown as IOrganizationTeam;

	it('takes a team with both on it, managed by the one', () => {
		expect(managesInTeams([teamOf(manager), teamOf(manager, member)], 'manager', 'lead')).toBe(true);
	});

	it.each([
		['the teams are not read', []],
		['they share no team', [teamOf(manager), teamOf(member)]],
		['they are only a member', [teamOf({ employeeId: 'manager' }, member)]],
		[
			'they hold the role without the flag',
			[teamOf({ employeeId: 'manager', role: { name: RolesEnum.MANAGER } }, member)]
		],
		['their own membership ended', [teamOf({ ...manager, isActive: false }, member)]],
		["the other's membership is archived", [teamOf(manager, { ...member, isArchived: true })]],
		['a team came without its members', [{ id: '1' } as IOrganizationTeam]]
	])('refuses when %s', (_, teams) => {
		expect(managesInTeams(teams, 'manager', 'lead')).toBe(false);
	});

	it('refuses a caller without an employee', () => {
		const teams = [teamOf({ isManager: true }, member)];
		expect(managesInTeams(teams, undefined, 'lead')).toBe(false);
	});
});
