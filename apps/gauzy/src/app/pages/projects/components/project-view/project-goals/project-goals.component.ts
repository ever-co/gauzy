import {
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	ElementRef,
	Input,
	OnChanges,
	OnDestroy,
	ViewChild,
	type SimpleChanges
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NbButtonModule, NbDialogService, NbIconModule, NbSpinnerModule, NbTooltipModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
	IEmployee,
	IGoal,
	IGoalGeneralSetting,
	IGoalTimeFrame,
	IKeyResult,
	IOrganizationProject,
	PermissionsEnum
} from '@gauzy/contracts';
import { ErrorHandlingService, GoalService, GoalSettingsService, KeyResultService, Store, ToastrService } from '@gauzy/ui-core/core';
import { GoalsComponentsModule } from '../../../../goals/goals-components.module';
import { EditObjectiveComponent } from '../../../../goals/edit-objective/edit-objective.component';
import { EditKeyResultsComponent } from '../../../../goals/edit-keyresults/edit-keyresults.component';
import { GoalDeleteConfirmComponent } from '../../../../goals/delete-confirm/delete-confirm.component';
import type { IGoalDetailsChange } from '../../../../goals/goal-details/goal-details.component';
import { KeyResultDetailsComponent } from '../../../../goals/keyresult-details/keyresult-details.component';
import { GoalProgressComponent } from '../../../../goals/goal-progress/goal-progress.component';
import { buildGoalRows, IGoalRow } from '../../../../goals/goal-rows';

/** The key-result statuses the list knows how to show (`KEY_RESULT_PAGE.UPDATE.STATUS.*`). */
const KEY_RESULT_STATUS_KEYS = ['ON_TRACK', 'NEEDS_ATTENTION', 'OFF_TRACK', 'NONE'];

/**
 * What the list reads of each objective: its owner, and its key results with their owners and leads. The key result
 * editor opens from the list and writes the lead it was given, so a lead not read here would be cleared on save. The
 * API cannot read a project's objectives alone, so every objective is read, but without the progress updates and
 * alignments only the details need.
 */
const LIST_RELATIONS = [
	'keyResults',
	'keyResults.owner',
	'keyResults.owner.user',
	'keyResults.lead',
	'ownerEmployee',
	'ownerEmployee.user',
	'ownerTeam',
	'organization'
];

/** What the open objective's details read of it: what the Goals page reads of every objective. */
const DETAIL_RELATIONS = [
	'keyResults',
	'keyResults.updates',
	'keyResults.goal',
	'ownerEmployee',
	'ownerEmployee.user',
	'organization',
	'ownerTeam',
	'lead',
	'lead.user',
	'keyResults.owner',
	'keyResults.owner.user',
	'keyResults.lead',
	'keyResults.lead.user',
	'keyResults.kpi',
	'alignedKeyResult',
	'alignedKeyResult.goal',
	'alignedKeyResult.goal.ownerEmployee',
	'alignedKeyResult.goal.ownerEmployee.user',
	'alignedKeyResult.goal.organization',
	'alignedKeyResult.goal.ownerTeam',
	'alignedKeyResult.owner',
	'alignedKeyResult.lead',
	'alignedKeyResult.updates'
];

/** An objective linked to the project, with the key results that link it. */
interface IProjectGoal {
	goal: IGoal;
	keyResults: IKeyResult[];
}

/**
 * The project page's Goals tab: the objectives with a key result on this project, each with those key results.
 * An objective is linked to a project only through its key results, so one added here is saved with its first key
 * result on this project; a key result added here is on this project too.
 */
@Component({
	selector: 'ga-project-goals',
	templateUrl: './project-goals.component.html',
	styleUrls: [
		'../../../../employees/view-employee/view-employee.component.scss',
		'../../project-quick-look/project-quick-look.component.scss',
		'./project-goals.component.scss'
	],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: true,
	imports: [
		CommonModule,
		RouterModule,
		NbButtonModule,
		NbIconModule,
		NbSpinnerModule,
		NbTooltipModule,
		TranslatePipe,
		// The objective and key result dialogs the Goals page opens.
		GoalsComponentsModule,
		GoalProgressComponent
	]
})
export class ProjectGoalsComponent implements OnChanges, OnDestroy {
	@Input() project: IOrganizationProject;
	@Input() organizationId: string;
	@Input() tenantId: string;
	@Input() organizationName: string;
	/** Bumped by the page's refresh: the list reads again, keeping what is on screen meanwhile. */
	@Input() reloadKey = 0;
	/** The project is archived: nothing is added to it. */
	@Input() archived = false;

	/** The Goals page, to see every objective. */
	readonly goalsLink = '/pages/goals';

	loading = false;
	failed = false;
	goals: IProjectGoal[] = [];
	/** The status, deadline and lateness of each objective and key result, by its id. */
	rows = new Map<string, IGoalRow>();
	/** A dialog is open, or its answer saving: a second press opens no second one. */
	busy = false;
	/** The objectives whose key results are hidden; the others show theirs, as they link the objective here. */
	private readonly collapsedGoalIds = new Set<string>();
	/**
	 * The objectives whose progress could not be written after one of their key results was saved: their row says so
	 * and offers to write it again, until that succeeds.
	 */
	private readonly progressPendingGoalIds = new Set<string>();
	/** The objective whose details are open beside the list, if any. */
	detailGoalId: string | null = null;
	/** That objective, read in full for its details once opened; none until it is. */
	detailGoal: IGoal | null = null;
	private detailSequence = 0;

	/** The details column, when an objective is open. */
	@ViewChild('detailPane') readonly detailPane?: ElementRef<HTMLElement>;
	/**
	 * Below 1200px the details column lies over the list rather than beside it, as on the Goals page. While it does,
	 * the list is inert, so the keyboard cannot reach the controls hidden under the column.
	 */
	private readonly overlayQuery: MediaQueryList | null =
		typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 1200px)') : null;
	private readonly onOverlayChange = () => (this.detailOverlays = !!this.overlayQuery?.matches);
	detailOverlays = !!this.overlayQuery?.matches;

	/** Every objective of the organization, for the objectives limit. */
	private objectiveCount = 0;
	private settings: IGoalGeneralSetting | null = null;
	private sequence = 0;
	private destroyed = false;

	constructor(
		private readonly goalService: GoalService,
		private readonly goalSettingsService: GoalSettingsService,
		private readonly keyResultService: KeyResultService,
		private readonly dialogService: NbDialogService,
		private readonly toastrService: ToastrService,
		private readonly errorHandlingService: ErrorHandlingService,
		private readonly store: Store,
		private readonly translateService: TranslateService,
		private readonly cdr: ChangeDetectorRef,
		private readonly hostRef: ElementRef<HTMLElement>
	) {
		this.overlayQuery?.addEventListener('change', this.onOverlayChange);
	}

	ngOnChanges(changes: SimpleChanges): void {
		// The page passes the project again after a refresh: only another project, or organization, starts empty.
		const project = changes['project'];
		const otherProject = !!project && project.previousValue?.id !== project.currentValue?.id;
		if (otherProject || changes['organizationId'] || changes['reloadKey']) {
			void this.load(!otherProject && !changes['organizationId']);
		}
	}

	ngOnDestroy(): void {
		this.destroyed = true;
		this.overlayQuery?.removeEventListener('change', this.onOverlayChange);
	}

	/** The details column is open and lies over the list. */
	get detailCoversList(): boolean {
		return this.detailOverlays && !!this.detailGoal;
	}

	/**
	 * Opens the objective's details beside the list, as on the Goals page. Where the column lies over the list, focus
	 * moves into it, since the list under it is inert.
	 */
	async openGoalDetails(goal: IGoal): Promise<void> {
		this.detailGoalId = goal.id;
		if ((await this.loadDetail()) && this.detailOverlays) {
			// Once the column has rendered.
			setTimeout(() => this.detailPane?.nativeElement.focus());
		}
	}

	/**
	 * Reads the open objective in full for its details: after every read of the list too, so its key results,
	 * progress and updates follow the list. One that is gone, or cannot be read, closes the details.
	 *
	 * @returns Whether the details show it.
	 */
	private async loadDetail(): Promise<boolean> {
		const goalId = this.detailGoalId;
		const sequence = ++this.detailSequence;
		// Another objective's details do not stay on screen while this one is read.
		if (this.detailGoal?.id !== goalId) this.detailGoal = null;
		if (!goalId) return false;
		let goal: IGoal | null = null;
		try {
			const { organizationId, tenantId } = this;
			const response = await this.goalService.getAllGoals(DETAIL_RELATIONS, { organizationId, tenantId, id: goalId });
			goal = response?.items?.[0] ?? null;
		} catch {
			// The service has shown the error.
		}
		if (sequence !== this.detailSequence || this.detailGoalId !== goalId) return false;
		if (!goal) this.detailGoalId = null;
		this.detailGoal = goal;
		this.cdr.markForCheck();
		return !!goal;
	}

	/** Closes the details; focus inside them goes back to the objective's row, not to the page. */
	closeGoalDetails(): void {
		const goalId = this.detailGoalId;
		const pane = this.detailPane?.nativeElement;
		const focusWasInPane = !!pane && pane.contains(document.activeElement);
		this.detailGoalId = null;
		this.detailGoal = null;
		this.detailSequence++;
		if (goalId && (focusWasInPane || this.detailOverlays)) {
			// Once the list is no longer inert.
			setTimeout(() =>
				this.hostRef.nativeElement.querySelector<HTMLElement>(`[data-goal-id="${CSS.escape(goalId)}"]`)?.focus()
			);
		}
	}

	/** Where the column lies over the list, Escape in it closes it, like a drawer. */
	onDetailEscape(): void {
		if (this.detailOverlays) this.closeGoalDetails();
	}

	/** Where the column lies over the list, a click on the uncovered part of the list closes the column. */
	onWorkspaceClick(event: MouseEvent): void {
		const pane = this.detailPane?.nativeElement;
		if (this.detailCoversList && pane && !pane.contains(event.target as Node)) {
			this.closeGoalDetails();
		}
	}

	/**
	 * The details deleted the objective, or changed one of its key results: the list reads again. A deletion closes
	 * the details only if they still show that objective.
	 */
	onGoalDetailsChanged({ change, goalId }: IGoalDetailsChange): void {
		if (change === 'deleted') {
			if (this.detailGoalId === goalId) this.closeGoalDetails();
			this.collapsedGoalIds.delete(goalId);
			this.objectiveCount = Math.max(0, this.objectiveCount - 1);
			this.toastrService.success('TOASTR.MESSAGE.OBJECTIVE_DELETED');
		}
		void this.load(true);
	}

	/** Edits the objective in the Goals page's dialog, from its details' Edit. */
	async editGoal(goal: IGoal): Promise<void> {
		if (!this.canEdit || this.busy) return;
		this.busy = true;
		try {
			const response = await firstValueFrom(
				this.dialogService.open(EditObjectiveComponent, {
					hasScroll: true,
					context: {
						data: goal,
						orgId: this.organizationId,
						orgName: this.organizationName,
						settings: this.settings
					},
					closeOnBackdropClick: false
				}).onClose
			);
			if (!response || this.destroyed) return;
			await this.goalService.update(goal.id, response);
			this.toastrService.success('TOASTR.MESSAGE.OBJECTIVE_UPDATED');
			void this.load(true);
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
		}
	}

	/**
	 * Opens a key result's details in the Goals page's dialog; a progress update, a task or a deletion filed there
	 * is read back into the list. The list reads key results without the updates and objective the details show, so
	 * the key result is read with them first; one that cannot be read opens nothing, nor one read for a project that
	 * is no longer the one shown — its read-only state would be the other project's.
	 */
	async openKeyResultDetails(keyResult: IKeyResult): Promise<void> {
		if (this.busy) return;
		const projectId = this.project?.id;
		this.busy = true;
		let detailed: IKeyResult | null = null;
		try {
			detailed = (await this.keyResultService.findKeyResult(keyResult.id))?.items?.[0] ?? null;
		} catch {
			// The service has shown the error.
		} finally {
			this.busy = false;
		}
		if (!detailed || this.destroyed || this.project?.id !== projectId) return;
		const response = await firstValueFrom(
			this.dialogService.open(KeyResultDetailsComponent, {
				hasScroll: true,
				context: { keyResult: detailed, readOnly: !this.canEdit },
				closeOnBackdropClick: false
			}).onClose
		);
		if (!response || this.destroyed) return;
		this.toastrService.success(
			response === 'deleted' ? 'TOASTR.MESSAGE.KEY_RESULT_DELETED' : 'TOASTR.MESSAGE.KEY_RESULT_UPDATED'
		);
		void this.load(true);
	}

	/** Enter on a key result's row itself opens its details; Enter on one of its buttons is the button's own. */
	onKeyResultRowEnter(event: Event, keyResult: IKeyResult): void {
		if (event.target === event.currentTarget) void this.openKeyResultDetails(keyResult);
	}

	isExpanded(goal: IGoal): boolean {
		return !this.collapsedGoalIds.has(goal.id);
	}

	/** The row's chevron: shows or hides the objective's key results. */
	toggleExpanded(goal: IGoal): void {
		if (this.collapsedGoalIds.has(goal.id)) {
			this.collapsedGoalIds.delete(goal.id);
		} else {
			this.collapsedGoalIds.add(goal.id);
		}
	}

	/** Enter on the row itself opens its details; Enter on one of its buttons is the button's own. */
	onGoalRowEnter(event: Event, goal: IGoal): void {
		if (event.target === event.currentTarget) void this.openGoalDetails(goal);
	}

	/** As the Goals page's actions: the objectives' edit permission. */
	get canEdit(): boolean {
		return this.store.hasPermission(PermissionsEnum.GOALS_EDIT) && !this.archived;
	}

	/**
	 * Reads the organization's objectives and keeps those with a key result on the project.
	 *
	 * @param keep Keep the list on screen while it is read again.
	 */
	async load(keep = false): Promise<void> {
		const { organizationId, tenantId } = this;
		const projectId = this.project?.id;
		if (!projectId || !organizationId) return;
		const sequence = ++this.sequence;
		this.loading = true;
		this.failed = false;
		if (!keep) {
			// Nothing of another project's, or organization's, objectives stays on screen.
			this.goals = [];
			this.detailGoalId = null;
			this.detailGoal = null;
			this.detailSequence++;
		}
		try {
			const [response, settings, timeFrames] = await Promise.all([
				this.goalService.getAllGoals(LIST_RELATIONS, { organizationId, tenantId }),
				this.goalSettingsService
					.getAllGeneralSettings({ organization: { id: organizationId }, tenantId })
					.then((res) => res?.items?.[res.items.length - 1] ?? null)
					.catch((): IGoalGeneralSetting | null => null),
				// Without them the rows only miss the deadlines their time frames give.
				this.goalSettingsService
					.getAllTimeFrames({ organization: { id: organizationId } })
					.then((res) => res?.items ?? [])
					.catch((): IGoalTimeFrame[] => [])
			]);
			if (sequence !== this.sequence) return;
			const items = response?.items ?? [];
			this.settings = settings;
			this.objectiveCount = items.length;
			// An objective that is gone, or of another organization, has no progress left to write here.
			for (const goalId of this.progressPendingGoalIds) {
				if (!items.some((goal) => goal.id === goalId)) this.progressPendingGoalIds.delete(goalId);
			}
			if (this.detailGoalId) {
				if (items.some((goal) => goal.id === this.detailGoalId)) {
					// The open objective's details follow the list.
					void this.loadDetail();
				} else {
					// It was deleted elsewhere: its details close rather than show a stale copy.
					this.detailGoalId = null;
					this.detailGoal = null;
					this.detailSequence++;
				}
			}
			// The status and deadline of each objective and key result, worked out as the Goals page does.
			this.rows = buildGoalRows(items, timeFrames);
			this.goals = items
				.map((goal) => ({
					goal,
					keyResults: (goal.keyResults ?? []).filter((keyResult) => keyResult.projectId === projectId)
				}))
				.filter(({ keyResults }) => keyResults.length > 0)
				.sort(
					(a, b) =>
						(a.goal.deadline || '').localeCompare(b.goal.deadline || '') ||
						a.goal.name.localeCompare(b.goal.name)
				);
		} catch {
			if (sequence !== this.sequence) return;
			this.failed = true;
		} finally {
			if (sequence === this.sequence) {
				this.loading = false;
				this.cdr.markForCheck();
			}
		}
	}

	/**
	 * Adds an objective with its first key result on this project, which is what links the objective here. The
	 * objective is saved only once its key result is given: cancelling either dialog saves nothing. The project is
	 * the one shown when the action starts, should another be opened while the dialogs or saves are pending.
	 */
	async addObjective(): Promise<void> {
		if (!this.canEdit || this.busy) return;
		if (this.settings && this.settings.maxObjectives <= this.objectiveCount) {
			this.limitReached('TOASTR.MESSAGE.MAX_OBJECTIVE_LIMIT');
			return;
		}
		const project = this.project;
		this.busy = true;
		try {
			const objective = await firstValueFrom(
				this.dialogService.open(EditObjectiveComponent, {
					hasScroll: true,
					context: {
						data: null,
						orgId: this.organizationId,
						orgName: this.organizationName,
						settings: this.settings
					},
					closeOnBackdropClick: false
				}).onClose
			);
			if (!objective || this.destroyed) return;
			// The objective does not exist yet: the key result dialog must not create one of its own.
			const keyResult = await this.openKeyResultDialog(project, null, objective.deadline, true);
			if (!keyResult || this.destroyed) return;
			// The services show their own errors.
			const goal = await this.goalService
				.createGoal({ ...objective, organizationId: this.organizationId, progress: 0 })
				.catch((): IGoal | null => null);
			if (!goal?.id) return;
			try {
				await this.keyResultService.createKeyResult({ ...keyResult, goalId: goal.id, projectId: project.id });
			} catch {
				// Without its key result the objective would not be on this project: it is taken back.
				const removed = await this.goalService.delete(goal.id).then(
					() => true,
					() => false
				);
				if (!removed) {
					// It stays, on the Goals page only: said so, to be finished or deleted there.
					this.objectiveCount++;
					this.toastrService.danger('PROJECT_VIEW.GOAL_ROLLBACK_FAILED', 'TOASTR.TITLE.ERROR', {
						name: goal.name
					});
				}
				return;
			}
			this.objectiveCount++;
			this.toastrService.success('TOASTR.MESSAGE.OBJECTIVE_ADDED');
			void this.load(true);
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
		}
	}

	/** Adds a key result to the objective, on the project shown when the action starts. */
	async addKeyResult(goal: IGoal): Promise<void> {
		if (!this.canEdit || this.busy) return;
		if (this.settings && this.settings.maxKeyResults <= (goal.keyResults?.length ?? 0)) {
			this.limitReached('TOASTR.MESSAGE.MAX_KEY_RESULT_LIMIT');
			return;
		}
		const project = this.project;
		this.busy = true;
		try {
			const response = await this.openKeyResultDialog(project, null, goal.deadline);
			if (!response || this.destroyed) return;
			// The service shows its own error.
			const keyResult = await this.keyResultService
				.createKeyResult({ ...response, goalId: goal.id, projectId: project.id })
				.catch((): IKeyResult | null => null);
			if (!keyResult) return;
			this.toastrService.success('TOASTR.MESSAGE.KEY_RESULT_ADDED');
			void this.load(true);
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
		}
	}

	/**
	 * Edits one of the objective's key results in the Goals page's dialog. Once the key result is saved, the
	 * objective's progress is worked out again from its key results as stored, so it matches them; a key result that
	 * could not be saved leaves the objective alone. A progress that could not be written is said so, the key result
	 * being saved, and stays pending on the objective's row, to be written again from there.
	 */
	async editKeyResult(goal: IGoal, keyResult: IKeyResult): Promise<void> {
		if (!this.canEdit || this.busy) return;
		const project = this.project;
		this.busy = true;
		let saved = false;
		try {
			const response = await this.openKeyResultDialog(project, keyResult, goal.deadline);
			if (!response || this.destroyed) return;
			// Kept on the project it was edited from whatever the dialog answers, so it stays on that project's tab.
			const keyResultData = { ...response, projectId: project.id };
			delete keyResultData.goal;
			delete keyResultData.updates;
			await this.keyResultService.update(keyResult.id, keyResultData);
			saved = true;
			if (await this.writeGoalProgress(goal.id)) {
				this.toastrService.success('TOASTR.MESSAGE.KEY_RESULT_UPDATED');
			} else {
				this.toastrService.warning('PROJECT_VIEW.GOAL_PROGRESS_NOT_SAVED', { name: goal.name });
			}
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
			if (saved && !this.destroyed) void this.load(true);
		}
	}

	/** The objective's progress could not be written after a key result was saved. */
	isProgressPending(goal: IGoal): boolean {
		return this.progressPendingGoalIds.has(goal.id);
	}

	/** Writes again the progress of an objective whose progress could not be written, from its row. */
	async retryGoalProgress(goal: IGoal): Promise<void> {
		if (!this.canEdit || this.busy) return;
		this.busy = true;
		let written = false;
		try {
			written = await this.writeGoalProgress(goal.id);
		} finally {
			this.busy = false;
		}
		if (this.destroyed) return;
		if (written) {
			this.toastrService.success('TOASTR.MESSAGE.OBJECTIVE_UPDATED');
			void this.load(true);
		} else {
			this.toastrService.warning('PROJECT_VIEW.GOAL_PROGRESS_RETRY_FAILED', { name: goal.name });
		}
	}

	/** Writes the objective's progress, keeping it pending on its row if that fails; whether it was written. */
	private async writeGoalProgress(goalId: string): Promise<boolean> {
		try {
			await this.saveGoalProgress(goalId);
			this.progressPendingGoalIds.delete(goalId);
			return true;
		} catch {
			this.progressPendingGoalIds.add(goalId);
			return false;
		}
	}

	/**
	 * Writes the objective's progress from its key results as stored now — read again, so a change filed by someone
	 * else meanwhile counts too. Only the progress is sent, with the name `PUT /goals/:id` requires: the objective's
	 * other fields, which someone may be editing meanwhile, are left as stored.
	 */
	private async saveGoalProgress(goalId: string): Promise<void> {
		const { organizationId, tenantId } = this;
		const response = await this.goalService.getAllGoals(['keyResults'], { organizationId, tenantId, id: goalId });
		const stored = response?.items?.[0];
		if (!stored) return;
		await this.goalService.update(goalId, {
			name: stored.name,
			organizationId,
			tenantId,
			progress: this.goalProgressOf(stored.keyResults ?? [])
		});
	}

	/**
	 * Deletes the objective, once confirmed in the Goals page's dialog: the objective goes for good, with all of its
	 * key results, as on the Goals page.
	 */
	async deleteGoal(goal: IGoal): Promise<void> {
		if (!this.canEdit || this.busy) return;
		this.busy = true;
		try {
			if (!(await this.confirmDelete('GOALS_PAGE.DELETE_OBJECTIVE')) || this.destroyed) return;
			await this.goalService.delete(goal.id);
			this.collapsedGoalIds.delete(goal.id);
			if (this.detailGoalId === goal.id) this.closeGoalDetails();
			this.objectiveCount = Math.max(0, this.objectiveCount - 1);
			this.toastrService.success('TOASTR.MESSAGE.OBJECTIVE_DELETED');
			void this.load(true);
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
		}
	}

	/** Deletes one of the objective's key results, once confirmed in the Goals page's dialog. */
	async deleteKeyResult(keyResult: IKeyResult): Promise<void> {
		if (!this.canEdit || this.busy) return;
		this.busy = true;
		try {
			if (!(await this.confirmDelete('GOALS_PAGE.DELETE_KEY_RESULT')) || this.destroyed) return;
			await this.keyResultService.delete(keyResult.id);
			this.toastrService.success('TOASTR.MESSAGE.KEY_RESULT_DELETED');
			void this.load(true);
		} catch (error) {
			this.errorHandlingService.handleError(error);
		} finally {
			this.busy = false;
		}
	}

	/** Asks in the Goals page's delete dialog; whether the delete was confirmed. */
	private async confirmDelete(title: string): Promise<boolean> {
		const answer = await firstValueFrom(
			this.dialogService.open(GoalDeleteConfirmComponent, {
				context: {
					data: {
						title: this.translateService.instant(title),
						message: this.translateService.instant('GOALS_PAGE.ARE_YOU_SURE')
					}
				},
				closeOnBackdropClick: true
			}).onClose
		);
		return answer === 'yes';
	}

	/**
	 * Opens the Goals page's key result dialog with the project shown and locked in it; resolves to what the dialog
	 * answers on Save, or to nothing.
	 *
	 * @param project The project the action started on, which the key result is saved on.
	 * @param keyResult The key result to edit, or none for a new one.
	 * @param goalDeadline The time frame of its objective.
	 * @param staged Its objective is saved only after the dialog answers: "Assign as objective" is not offered.
	 */
	private openKeyResultDialog(
		project: IOrganizationProject,
		keyResult: IKeyResult | null,
		goalDeadline: string,
		staged = false
	): Promise<any> {
		return firstValueFrom(
			this.dialogService.open(EditKeyResultsComponent, {
				hasScroll: true,
				context: {
					data: keyResult,
					orgId: this.organizationId,
					orgName: this.organizationName,
					goalDeadline,
					settings: this.settings,
					project: { id: project.id, name: project.name },
					hideAssignAsObjective: staged
				},
				closeOnBackdropClick: false
			}).onClose
		);
	}

	/** The objective's progress from its key results', by their weights, as the Goals page has it. */
	private goalProgressOf(keyResults: IKeyResult[]): number {
		const weightTotal = keyResults.reduce((total, { weight }) => total + (Number(weight) || 0), 0);
		if (!weightTotal) return 0;
		const progressTotal = keyResults.reduce(
			(total, { progress, weight }) => total + (Number(progress) || 0) * (Number(weight) || 0),
			0
		);
		return Math.round(progressTotal / weightTotal);
	}

	private limitReached(message: string): void {
		this.toastrService.info(message, 'TOASTR.TITLE.MAX_LIMIT_REACHED');
	}

	/** Who owns the objective: its employee, its team, or the organization. */
	ownerOf(goal: IGoal): string {
		return this.employeeName(goal.ownerEmployee) || goal.ownerTeam?.name || goal.organization?.name || '';
	}

	employeeName(employee?: IEmployee): string {
		return employee?.user?.name || employee?.fullName || '';
	}

	/** The day a row is due, saying so when that has passed, as the Goals page's title has it. */
	deadlineTitle(row?: IGoalRow): string {
		if (!row?.deadline) return '';
		const date = row.deadline.toLocaleDateString(this.translateService.getCurrentLang(), {
			year: 'numeric',
			month: 'short',
			day: 'numeric'
		});
		return row.overdue
			? `${this.translateService.instant('DASHBOARD_PAGE.PROJECT_MANAGEMENT_VIEW.OVERDUE')}: ${date}`
			: date;
	}

	/** A key result's status as its `KEY_RESULT_PAGE.UPDATE.STATUS` key; one never reported reads as None. */
	statusKey(status?: string): string {
		const key = (status || 'none').trim().toUpperCase().replace(/\s+/g, '_');
		return KEY_RESULT_STATUS_KEYS.includes(key) ? key : 'NONE';
	}
}
