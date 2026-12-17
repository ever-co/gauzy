import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbAlertModule, NbButtonModule, NbCardModule, NbIconModule, NbSpinnerModule } from '@nebular/theme';
import { firstValueFrom } from 'rxjs';
import { distinctUntilChanged, filter, map } from 'rxjs/operators';
import {
	ID,
	IEmployee,
	IOrganization,
	IOrganizationProject,
	IOrganizationTeam,
	IPagination,
	ITask,
	RolesEnum
} from '@gauzy/contracts';
import { API_PREFIX, toParams } from '@gauzy/ui-core/common';
import {
	EmployeesService,
	OrganizationContextService,
	OrganizationProjectsService,
	OrganizationTeamsService,
	Store,
	UsersOrganizationsService
} from '@gauzy/ui-core/core';

/** One person as the page shows them. */
export interface GardPerson {
	employeeId: ID;
	name: string;
	manager: boolean;
}

/** A team with its people, as the page shows it. */
export interface GardTeam {
	id: ID;
	name: string;
	people: GardPerson[];
}

/** A project with its people, as the page shows it. */
export interface GardProject {
	id: ID;
	name: string;
	people: GardPerson[];
	teams: string[];
}

/** The name of an employee, from its user. */
export function personName(employee: IEmployee | undefined | null): string {
	const user = employee?.user;
	const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim();
	return name || user?.email || employee?.fullName || '(bez nazwy)';
}

/** The people of a team or a project from its `members` (team: role MANAGER = kierownik; project: isManager). */
export function peopleOf(members: any[] | undefined): GardPerson[] {
	return (members ?? [])
		.filter((member) => member?.employee && !member.employee.isArchived && member.employee.isActive !== false)
		.map((member) => ({
			employeeId: member.employeeId ?? member.employee.id,
			name: personName(member.employee),
			manager: member.role?.name === RolesEnum.MANAGER || member.isManager === true
		}))
		.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}

/** The active employees of the organization who are in no team. */
export function peopleWithoutTeam(employees: IEmployee[], teams: GardTeam[]): GardPerson[] {
	const inTeam = new Set(teams.flatMap((team) => team.people.map((person) => person.employeeId)));
	return employees
		.filter((employee) => employee.isActive !== false && !employee.isArchived && !inTeam.has(employee.id))
		.map((employee) => ({ employeeId: employee.id, name: personName(employee), manager: false }))
		.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}

/**
 * [GARD] Organizacja — one simple page to see who is where: the organizations of the signed-in user, the teams of the
 * selected one with their people and tasks, the projects with their people, and warnings for what breaks the Timer
 * (a person in no team, a project with no people). It only reads; changes are made on the usual Gauzy pages it links to.
 */
@Component({
	selector: 'ga-gard-organization-overview',
	standalone: true,
	imports: [RouterLink, NbCardModule, NbButtonModule, NbIconModule, NbSpinnerModule, NbAlertModule],
	templateUrl: './organization-overview.component.html',
	styleUrls: ['./organization-overview.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush
})
export class OrganizationOverviewComponent implements OnInit {
	private readonly store = inject(Store);
	private readonly http = inject(HttpClient);
	private readonly destroyRef = inject(DestroyRef);
	private readonly usersOrganizationsService = inject(UsersOrganizationsService);
	private readonly organizationContextService = inject(OrganizationContextService);
	private readonly teamsService = inject(OrganizationTeamsService);
	private readonly projectsService = inject(OrganizationProjectsService);
	private readonly employeesService = inject(EmployeesService);

	readonly organizations = signal<IOrganization[]>([]);
	readonly organization = signal<IOrganization | null>(null);
	readonly switching = signal<ID | null>(null);
	readonly loading = signal(false);
	readonly failed = signal(false);
	readonly teams = signal<GardTeam[]>([]);
	readonly projects = signal<GardProject[]>([]);
	readonly employees = signal<IEmployee[]>([]);
	readonly selectedTeamId = signal<ID | null>(null);
	readonly tasks = signal<ITask[]>([]);
	readonly tasksLoading = signal(false);
	readonly tasksFailed = signal(false);

	readonly selectedTeam = computed(() => this.teams().find((team) => team.id === this.selectedTeamId()) ?? null);
	readonly withoutTeam = computed(() => peopleWithoutTeam(this.employees(), this.teams()));
	readonly projectsWithoutPeople = computed(() => this.projects().filter((project) => !project.people.length));
	readonly userId = computed(() => this.store.user?.id);

	ngOnInit(): void {
		void this.loadOrganizations();
		this.store.selectedOrganization$
			.pipe(
				filter((organization: IOrganization) => !!organization?.id),
				distinctUntilChanged((a: IOrganization, b: IOrganization) => a.id === b.id),
				map((organization: IOrganization) => organization),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((organization) => {
				this.organization.set(organization);
				void this.loadOrganization(organization);
			});
	}

	/** The organizations the signed-in user belongs to (the same list as the switcher in the header). */
	private async loadOrganizations(): Promise<void> {
		const user = this.store.user;
		if (!user?.id) return;
		try {
			const { items = [] } = await this.usersOrganizationsService.getAll(['organization'], {
				userId: user.id,
				tenantId: user.tenantId
			});
			const unique = new Map<ID, IOrganization>();
			items
				.filter((item) => item.isActive !== false && !item.isArchived && item.organization)
				.forEach((item) => unique.set(item.organization.id, item.organization));
			this.organizations.set([...unique.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl')));
		} catch {
			this.organizations.set([]);
		}
	}

	/** Switches the whole app to another organization, as the switcher in the header does. */
	async pickOrganization(organization: IOrganization): Promise<void> {
		if (organization.id === this.organization()?.id || this.switching()) return;
		this.switching.set(organization.id);
		try {
			await this.organizationContextService.switchOrganization(organization);
		} finally {
			this.switching.set(null);
		}
	}

	/** Teams, projects and employees of the organization. */
	private async loadOrganization(organization: IOrganization): Promise<void> {
		const { id: organizationId, tenantId } = organization;
		this.loading.set(true);
		this.failed.set(false);
		this.selectedTeamId.set(null);
		this.tasks.set([]);
		try {
			const [teams, projects, employees] = await Promise.all([
				this.teamsService.getAll(['members', 'members.role', 'members.employee', 'members.employee.user'], {
					organizationId,
					tenantId
				}),
				this.projectsService.getAll(['members', 'members.employee', 'members.employee.user', 'teams'], {
					organizationId,
					tenantId
				}),
				firstValueFrom(this.employeesService.getAll(['user'], { organizationId, tenantId }))
			]);
			if (this.organization()?.id !== organizationId) return;
			this.teams.set(
				(teams?.items ?? [])
					.map((team: IOrganizationTeam) => ({ id: team.id, name: team.name, people: peopleOf(team.members) }))
					.sort((a, b) => a.name.localeCompare(b.name, 'pl'))
			);
			this.projects.set(
				(projects?.items ?? [])
					.filter((project: IOrganizationProject) => !project.isArchived)
					.map((project: IOrganizationProject) => ({
						id: project.id,
						name: project.name,
						people: peopleOf(project.members),
						teams: (project.teams ?? []).map((team) => team.name)
					}))
					.sort((a, b) => a.name.localeCompare(b.name, 'pl'))
			);
			this.employees.set(employees?.items ?? []);
			const first = this.teams()[0];
			if (first) this.pickTeam(first);
		} catch {
			this.failed.set(true);
		} finally {
			this.loading.set(false);
		}
	}

	/** Shows the people and the tasks of a team. */
	pickTeam(team: GardTeam): void {
		this.selectedTeamId.set(team.id);
		void this.loadTasks(team);
	}

	/** The tasks assigned to the team (as the team's own page loads them). */
	private async loadTasks(team: GardTeam): Promise<void> {
		const organization = this.organization();
		if (!organization) return;
		this.tasksLoading.set(true);
		this.tasksFailed.set(false);
		try {
			const result = await firstValueFrom(
				this.http.get<IPagination<ITask>>(`${API_PREFIX}/tasks/team`, {
					params: toParams({
						where: { organizationId: organization.id, tenantId: organization.tenantId, teams: [team.id] },
						relations: ['project', 'members', 'members.user']
					})
				})
			);
			if (this.selectedTeamId() === team.id) this.tasks.set(result?.items ?? []);
		} catch {
			if (this.selectedTeamId() === team.id) {
				this.tasks.set([]);
				this.tasksFailed.set(true);
			}
		} finally {
			if (this.selectedTeamId() === team.id) this.tasksLoading.set(false);
		}
	}

	/** „Imię Nazwisko, Imię Nazwisko” of the people a task is assigned to. */
	taskPeople(task: ITask): string {
		return (task.members ?? []).map((employee) => personName(employee)).join(', ');
	}

	/** Names joined for a line of text. */
	names(people: GardPerson[]): string {
		return people.map((person) => person.name).join(', ');
	}
}
