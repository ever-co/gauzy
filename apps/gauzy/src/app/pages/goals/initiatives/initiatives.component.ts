import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { filter, firstValueFrom, tap } from 'rxjs';
import {
	ID,
	IEmployee,
	IGoal,
	IOrganization,
	IOrganizationStrategicInitiativeRead,
	IOrganizationStrategicSignals,
	IOrganizationTeam,
	PermissionsEnum
} from '@gauzy/contracts';
import { distinctUntilChange } from '@gauzy/ui-core/common';
import {
	EmployeesService,
	ErrorHandlingService,
	GoalService,
	OrganizationTeamsService,
	Store,
	StrategicInitiativesService,
	ToastrService
} from '@gauzy/ui-core/core';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import { GoalDeleteConfirmComponent } from '../delete-confirm/delete-confirm.component';
import { IGoalsSummary, summarizeGoals } from '../goal-rows';
import { InitiativeMutationComponent } from './initiative-mutation/initiative-mutation.component';
import { parseInitiativeSignals } from './initiative-signals';

/**
 * Goals → Initiatives: the strategic initiatives of the selected organization the user may see (the server
 * applies the `leadership` / `organization` / `team` visibility), with their state, visibility, directly
 * linked teams, aligned projects and goals (and the progress of these), steward and signals. Creating, editing and deleting follow the
 * `ORG_STRATEGIC_INITIATIVE_*` permissions.
 */
@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-strategic-initiatives',
	templateUrl: './initiatives.component.html',
	styleUrls: ['./initiatives.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class InitiativesComponent extends TranslationBaseComponent implements OnInit {
	public readonly PermissionsEnum = PermissionsEnum;
	public initiatives: IOrganizationStrategicInitiativeRead[] = [];
	public loading = false;
	public organization: IOrganization;
	private teamsById = new Map<ID, IOrganizationTeam>();
	private goalsById = new Map<ID, IGoalsSummary>();
	private employeesById = new Map<ID, IEmployee>();
	/** The latest load: a response or failure of an earlier one (another organization) is discarded. */
	private loadGeneration = 0;

	private readonly store = inject(Store);
	private readonly dialogService = inject(NbDialogService);
	private readonly toastrService = inject(ToastrService);
	private readonly errorHandlingService = inject(ErrorHandlingService);
	private readonly strategicInitiativesService = inject(StrategicInitiativesService);
	private readonly organizationTeamsService = inject(OrganizationTeamsService);
	private readonly goalService = inject(GoalService);
	private readonly employeesService = inject(EmployeesService);
	private readonly cdr = inject(ChangeDetectorRef);
	private readonly router = inject(Router);

	constructor() {
		super(inject(TranslateService));
	}

	ngOnInit(): void {
		this.store.selectedOrganization$
			.pipe(
				filter((organization: IOrganization) => !!organization),
				distinctUntilChange(),
				tap((organization: IOrganization) => (this.organization = organization)),
				tap(() => this.load()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Loads the initiatives the user may see, and the organization's teams, goals and employees for what they are
	 * linked to: one of these that cannot be read leaves its cells empty.
	 */
	async load(): Promise<void> {
		if (!this.organization) {
			return;
		}
		const { id: organizationId, tenantId } = this.organization;
		const generation = ++this.loadGeneration;
		const isCurrent = () => generation === this.loadGeneration;
		this.loading = true;
		try {
			const [initiatives, teams, goals, employees] = await Promise.all([
				this.strategicInitiativesService.getAll(organizationId, tenantId),
				this.organizationTeamsService
					.getAll([], { organizationId, tenantId })
					.catch(() => ({ items: [] as IOrganizationTeam[], total: 0 })),
				this.goalService.getAllGoals([], { organizationId, tenantId }).catch(() => null),
				firstValueFrom(this.employeesService.getAll(['user'], { organizationId, tenantId })).catch(() => null)
			]);
			if (!isCurrent()) {
				return;
			}
			this.initiatives = initiatives?.items ?? [];
			this.teamsById = new Map((teams?.items ?? []).map((team) => [team.id, team]));
			this.goalsById = new Map(
				this.initiatives.map(({ id }) => [
					id,
					summarizeGoals(
						goals && goals.items.filter((goal: IGoal) => goal.organizationStrategicInitiativeId === id)
					)
				])
			);
			this.employeesById = new Map((employees?.items ?? []).map((employee) => [employee.id, employee]));
		} catch (error) {
			if (isCurrent()) {
				this.errorHandlingService.handleError(error);
			}
		} finally {
			if (isCurrent()) {
				this.loading = false;
				this.cdr.markForCheck();
			}
		}
	}

	/**
	 * A click anywhere on a row opens the initiative, not only on its title. A click on the title link or on
	 * one of the row's buttons is theirs: the link already navigates, and Edit / Delete do their own thing.
	 * Keyboard users have the title link, so the row itself is not a second tab stop.
	 */
	openInitiative(event: MouseEvent, initiative: IOrganizationStrategicInitiativeRead): void {
		if ((event.target as Element).closest('a, button')) {
			return;
		}
		// Selecting text in the row is not a click on it.
		if (window.getSelection()?.toString()) {
			return;
		}
		this.router.navigate(['/pages/goals/initiatives', initiative.id]);
	}

	/** The names of the teams an initiative is linked to directly. */
	teamNames(initiative: IOrganizationStrategicInitiativeRead): string[] {
		const ids = initiative.teamIds ?? (initiative.teams ?? []).map((team) => team.id);
		return ids.map((id) => this.teamsById.get(id)?.name ?? initiative.teams?.find((t) => t.id === id)?.name ?? id);
	}

	/** The goals aligned to an initiative: how many, and how far along they are. */
	goals({ id }: IOrganizationStrategicInitiativeRead): IGoalsSummary {
		return this.goalsById.get(id) ?? summarizeGoals(null);
	}

	stewardName({ stewardId }: IOrganizationStrategicInitiativeRead): string {
		const user = this.employeesById.get(stewardId)?.user;
		return user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || '—';
	}

	signals(initiative: IOrganizationStrategicInitiativeRead): IOrganizationStrategicSignals {
		return parseInitiativeSignals(initiative.signals);
	}

	/** Opens the create (no initiative) or edit dialog, and reloads when it saved. */
	async edit(initiative?: IOrganizationStrategicInitiativeRead): Promise<void> {
		const dialog = this.dialogService.open(InitiativeMutationComponent, {
			context: { initiative, organization: this.organization },
			closeOnBackdropClick: false
		});
		const saved = await firstValueFrom(dialog.onClose);
		if (saved) {
			await this.load();
		}
	}

	async delete(initiative: IOrganizationStrategicInitiativeRead): Promise<void> {
		const dialog = this.dialogService.open(GoalDeleteConfirmComponent, {
			context: {
				data: {
					title: this.getTranslation('STRATEGIC_INITIATIVES.DELETE_TITLE'),
					message: this.getTranslation('STRATEGIC_INITIATIVES.DELETE_CONFIRMATION', {
						name: initiative.title
					})
				}
			},
			closeOnBackdropClick: true
		});
		const response = await firstValueFrom(dialog.onClose);
		if (response !== 'yes') {
			return;
		}
		try {
			await this.strategicInitiativesService.delete(initiative.id);
			this.toastrService.success('STRATEGIC_INITIATIVES.DELETED', { name: initiative.title });
			await this.load();
		} catch (error) {
			this.errorHandlingService.handleError(error);
		}
	}
}
