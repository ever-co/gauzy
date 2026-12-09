import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ID, TimeFrameStatusEnum } from '@gauzy/contracts';
import { GoalService, GoalSettingsService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { progressStatus } from '../../goals/goal-rows';
import { EditTimeFrameComponent } from '../edit-time-frame/edit-time-frame.component';
import { GoalSettingsRecordPage } from '../goal-settings-record-page';
import { ITimeFrameDue, ITimeFrameWithGoals, timeFrameDue } from '../goal-settings-record-view';
import {
	buildGoalRows,
	countGoalStates,
	countStatuses,
	IOtherTimeFrame,
	IStatusCount,
	ITimeFrameCount,
	ITimeFrameGoalRow,
	ITimeFramePace,
	loadTimeFrames,
	OTHER_TIME_FRAMES_SHOWN,
	otherTimeFrames,
	paceOf
} from './time-frame-view';

/**
 * A time frame on its own page, `/pages/goals/settings/time-frame/:id`: its name, status and dates, how far along its
 * objectives are against how much of it has passed, each objective and key result with its progress, the other time
 * frames, and when it was created.
 *
 * A user who may edit goals edits or deletes it from here, with the dialogs the list uses.
 */
@Component({
	selector: 'ga-time-frame-view-page',
	templateUrl: './time-frame-view-page.component.html',
	styleUrls: ['../goal-settings-record-page.scss', './time-frame-view-page.component.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class TimeFrameViewPageComponent extends GoalSettingsRecordPage<ITimeFrameWithGoals> {
	private readonly goalSettingsService = inject(GoalSettingsService);
	private readonly goalService = inject(GoalService);

	protected readonly path = 'time-frame';
	/** The colour of a progress, as the bars of the lists have it. */
	readonly progressStatus = progressStatus;
	readonly goalsLink = '/pages/goals';

	isActive = false;
	due: ITimeFrameDue | null = null;
	pace: ITimeFramePace = { progress: null, elapsed: null, expected: null, lead: null };
	goals: ITimeFrameGoalRow[] = [];
	/** The objectives could not be read, which is not to have none. */
	goalsFailed = false;
	goalStates: ITimeFrameCount[] = [];
	keyResultCount = 0;
	statusCounts: IStatusCount[] = [];
	/** The other time frames: the ones listed, and how many there are. */
	others: IOtherTimeFrame[] = [];
	othersCount = 0;

	/** The objectives whose key results are folded away. */
	private readonly folded = new Set<ID>();

	isFolded(id: ID): boolean {
		return this.folded.has(id);
	}

	/** Folds an objective's key results away, or shows them again. */
	toggle(id: ID): void {
		if (!this.folded.delete(id)) {
			this.folded.add(id);
		}
	}

	/** Edits the time frame in the list's dialog, then reads it again. */
	async edit(): Promise<void> {
		const { record } = this;
		if (!record || this.busy) {
			return;
		}
		const isCurrent = this.currentLoad();
		const dialog = this.dialogService.open(EditTimeFrameComponent, {
			// The dialog takes the status as the list's rows carry it.
			context: { timeFrame: { ...record, status: { text: record.status } }, type: 'edit' },
			closeOnBackdropClick: false
		});
		if ((await firstValueFrom(dialog.onClose)) && isCurrent()) {
			await this.load(true);
		}
	}

	/** Deletes the time frame, once confirmed, and goes back to the list. */
	async delete(): Promise<void> {
		const { record } = this;
		if (
			!record ||
			this.busy ||
			!(await this.confirmDelete(
				'GOALS_PAGE.SETTINGS.DELETE_TIME_FRAME_TITLE',
				'GOALS_PAGE.SETTINGS.DELETE_TIME_FRAME_CONFIRMATION'
			))
		) {
			return;
		}
		await this.remove(async () => {
			await this.goalSettingsService.deleteTimeFrame(record.id);
			this.toastrService.success('TOASTR.MESSAGE.TIME_FRAME_DELETED', { name: record.name });
		});
	}

	protected read(scope: IRecordViewScope): Promise<ITimeFrameWithGoals[]> {
		return loadTimeFrames(this.goalSettingsService, this.goalService, scope);
	}

	protected describe(timeFrame: ITimeFrameWithGoals): void {
		const locale = this.translateService.getCurrentLang() || 'en';
		this.isActive = timeFrame.status === TimeFrameStatusEnum.ACTIVE;
		this.pace = paceOf(timeFrame);
		this.due = timeFrameDue(timeFrame, this.pace.progress);
		this.goalsFailed = timeFrame.goals === null;
		this.goals = buildGoalRows(timeFrame, this.organization?.name ?? '', locale);
		this.goalStates = countGoalStates(this.goals);
		const keyResults = this.goals.flatMap((goal) => goal.keyResults);
		this.keyResultCount = keyResults.length;
		this.statusCounts = countStatuses(keyResults);

		const others = otherTimeFrames(timeFrame.id, this.records);
		this.others = others.slice(0, OTHER_TIME_FRAMES_SHOWN);
		this.othersCount = others.length;
	}
}
