import * as moment from 'moment';
import { ID, IEmployee, IOrganization, IOrganizationTeam, ITimeLog, RolesEnum } from '@gauzy/contracts';
import {
	ITeamPerson,
	ITeamPersonDay,
	activityOf,
	avatarOf,
	presenceOf,
	toPercentage,
	workPeriodOf
} from '../../dashboard/team/team-dashboard.utils';

/** What the card shows beyond the lead's own record, read when the card is asked for. */
export interface IGoalLeadReads {
	/** Today's time logs; `null` while they are not read, or when they could not or may not be. */
	logs: ITimeLog[] | null;
	teams: IOrganizationTeam[];
}

export type IGoalLeadAccess = Pick<ITeamPerson, 'canViewDetails' | 'canViewProfile' | 'canMessage'>;

/**
 * Whether an employee manages another in one of the teams, as the time-log read decides it: by the membership's
 * manager flag (the Manager role alone gives no access to the members' time), with both memberships in effect.
 */
export function managesInTeams(teams: IOrganizationTeam[], managerId: ID | undefined, employeeId: ID): boolean {
	if (!managerId) {
		return false;
	}
	return teams.some(({ members = [] }) => {
		const inEffect = members.filter((member) => member.isActive !== false && !member.isArchived);
		return (
			inEffect.some((member) => member.employeeId === managerId && member.isManager === true) &&
			inEffect.some((member) => member.employeeId === employeeId)
		);
	});
}

/** The lead of an objective as the Teams dashboard's member card shows a person. */
export function goalLeadPerson(
	lead: IEmployee,
	{ logs, teams }: IGoalLeadReads,
	access: IGoalLeadAccess,
	organization: IOrganization | null
): ITeamPerson {
	const user = lead.user;
	const ownLogs = logs?.filter((log) => log.employeeId === lead.id) ?? null;
	const latest = latestLogOf(ownLogs ?? []);
	const team = teamOf(lead, teams, ownLogs ?? []);
	const membership = team?.members?.find((member) => member.employeeId === lead.id);
	return {
		employeeId: lead.id,
		name: user?.name || lead.fullName || '',
		avatarUrl: avatarOf(user?.image?.fullUrl || user?.imageUrl),
		presence: presenceOf(lead, !!latest?.isRunning),
		email: user?.email || null,
		bio: lead.short_description?.trim() || null,
		since: lead.startedWorkOn ? moment(lead.startedWorkOn).format('ll') : null,
		teamName: team?.name ?? null,
		isManager: membership?.isManager === true || membership?.role?.name === RolesEnum.MANAGER,
		timeZone: user?.timeZone || null,
		day: ownLogs ? dayOf(ownLogs, latest, organization) : null,
		...access
	};
}

function dayOf(logs: ITimeLog[], latest: ITimeLog | null, organization: IOrganization | null): ITeamPersonDay {
	const duration = logs.reduce((total, log) => total + (log.duration || 0), 0);
	const workPeriod = workPeriodOf(organization);
	return {
		duration,
		activity: activityOf(logs.flatMap((log) => log.timeSlots ?? [])),
		// Time without a task counts as one line, as on the Teams dashboard.
		tasksCount: new Set(logs.map((log) => log.taskId ?? null)).size,
		workPeriod,
		workdayShare: toPercentage(duration, workPeriod),
		task: latest ? { title: latest.task?.title || null, projectName: latest.project?.name || null } : null
	};
}

/** The log the lead is on now, or was on last: a running one wins, then the latest start. */
function latestLogOf(logs: ITimeLog[]): ITimeLog | null {
	const startOf = (log: ITimeLog) => new Date(log.startedAt).getTime() || 0;
	return logs.reduce<ITimeLog | null>((latest, log) => {
		if (!latest || (log.isRunning && !latest.isRunning)) {
			return log;
		}
		return !!log.isRunning === !!latest.isRunning && startOf(log) > startOf(latest) ? log : latest;
	}, null);
}

/** The lead's team with the largest share of their day; without time today, the first one they belong to. */
function teamOf(lead: IEmployee, teams: IOrganizationTeam[], logs: ITimeLog[]): IOrganizationTeam | null {
	const timeOn = (team: IOrganizationTeam) =>
		logs.reduce((total, log) => total + (log.organizationTeamId === team.id ? log.duration || 0 : 0), 0);
	return (
		teams
			.filter((team) => team.members?.some((member) => member.employeeId === lead.id))
			.sort((a, b) => timeOn(b) - timeOn(a))[0] ?? null
	);
}
