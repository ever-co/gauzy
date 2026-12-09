import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ID, IKPI } from '@gauzy/contracts';
import { EmployeesService, GoalService, GoalSettingsService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { progressStatus } from '../../goals/goal-rows';
import { EditKpiComponent } from '../edit-kpi/edit-kpi.component';
import { formatValue } from '../goal-settings-format';
import { GoalSettingsRecordPage } from '../goal-settings-record-page';
import { countStatuses, IStatusCount } from '../time-frame-view/time-frame-view';
import {
	buildUseRows,
	gapOf,
	IKpiGap,
	IKpiUseRow,
	IKpiWithUses,
	IOtherKpi,
	loadKpis,
	metricKeyOf,
	operatorKeyOf,
	OTHER_KPIS_SHOWN,
	otherKpis,
	usesOf
} from './kpi-view';

/**
 * A KPI on its own page, `/pages/goals/settings/kpi/:id`: its name, description and values, how far it is from its
 * target, the key results it measures with their progress, the other KPIs, and when it was created.
 *
 * A user who may edit goals edits, archives or deletes it from here, with the dialogs the list uses.
 */
@Component({
	selector: 'ga-kpi-view-page',
	templateUrl: './kpi-view-page.component.html',
	// The time frame page's bars, statuses and notice.
	styleUrls: [
		'../goal-settings-record-page.scss',
		'../time-frame-view/time-frame-view-page.component.scss',
		'./kpi-view-page.component.scss'
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class KpiViewPageComponent extends GoalSettingsRecordPage<IKpiWithUses> {
	private readonly goalSettingsService = inject(GoalSettingsService);
	private readonly goalService = inject(GoalService);
	private readonly employeesService = inject(EmployeesService);

	protected readonly path = 'kpi';
	/** The colour of a progress, as the bars of the lists have it. */
	readonly progressStatus = progressStatus;
	readonly goalsLink = '/pages/goals';

	current: string | null = null;
	target: string | null = null;
	metricKey: string | null = null;
	operatorKey: string | null = null;
	gap: IKpiGap = { progress: 0, met: false, away: '' };
	/** The key results it measures. */
	uses: IKpiUseRow[] = [];
	/** They could not be read, which is not to have none. */
	usesFailed = false;
	statusCounts: IStatusCount[] = [];
	/** The other KPIs: the ones listed, and how many there are. */
	others: IOtherKpi[] = [];
	othersCount = 0;

	/** Edits the KPI in the list's dialog, then reads it again. */
	async edit(): Promise<void> {
		const { record } = this;
		if (!record || this.busy) {
			return;
		}
		const isCurrent = this.currentLoad();
		const dialog = this.dialogService.open(EditKpiComponent, {
			context: { selectedKPI: record, type: 'edit' },
			closeOnBackdropClick: false
		});
		if ((await firstValueFrom(dialog.onClose)) && isCurrent()) {
			await this.load(true);
		}
	}

	/**
	 * Archives the KPI, once confirmed and unless key results measure it, and goes back to the list, whose archived
	 * records bring it back.
	 */
	async archive(): Promise<void> {
		const { record } = this;
		if (!record || this.busy || !(await this.confirmArchive('GOALS_PAGE.SETTINGS.ARCHIVE_KPI_TITLE'))) {
			return;
		}
		await this.remove(async () => {
			if (!(await this.isFree(record))) {
				return false;
			}
			await this.goalSettingsService.archiveKPI(record.id);
			this.toastrService.success('TOASTR.MESSAGE.GOAL_SETTING_ARCHIVED', { name: record.name });
		});
	}

	/** Deletes the KPI, once confirmed and unless key results measure it, and goes back to the list. */
	async delete(): Promise<void> {
		const { record } = this;
		if (
			!record ||
			this.busy ||
			!(await this.confirmDelete(
				'GOALS_PAGE.SETTINGS.DELETE_KPI_TITLE',
				'GOALS_PAGE.SETTINGS.DELETE_KPI_CONFIRMATION'
			))
		) {
			return;
		}
		await this.remove(async () => {
			if (!(await this.isFree(record))) {
				return false;
			}
			await this.goalSettingsService.deleteKPI(record.id);
			this.toastrService.success('TOASTR.MESSAGE.KPI_DELETED');
		});
	}

	protected read(scope: IRecordViewScope, id: ID): Promise<IKpiWithUses[]> {
		const { goalSettingsService, goalService, employeesService } = this;
		return loadKpis({ goalSettingsService, goalService, employeesService }, scope, id);
	}

	protected describe(kpi: IKpiWithUses): void {
		const locale = this.translateService.getCurrentLang() || 'en';
		this.current = formatValue(kpi.currentValue, kpi.unit, locale);
		this.target = formatValue(kpi.targetValue, kpi.unit, locale);
		this.metricKey = metricKeyOf(kpi);
		this.operatorKey = operatorKeyOf(kpi);
		this.gap = gapOf(kpi, locale);
		this.usesFailed = kpi.uses === null;
		this.uses = buildUseRows(kpi, locale);
		this.statusCounts = countStatuses(this.uses);

		const others = otherKpis(kpi.id, this.records, locale);
		this.others = others.slice(0, OTHER_KPIS_SHOWN);
		this.othersCount = others.length;
	}

	/**
	 * Whether no key result measures the KPI, as of now: one that does cannot lose it, since its screens read it. Says
	 * which objectives they belong to when there are any.
	 */
	private async isFree({ id, name }: IKPI): Promise<boolean> {
		const { id: organizationId, tenantId } = this.organization;
		const { items } = await this.goalService.getAllGoals(['keyResults'], { organizationId, tenantId });
		const goals = new Set(usesOf(id, items).map(({ goal }) => goal.name));
		if (goals.size === 0) {
			return true;
		}
		this.toastrService.warning('TOASTR.MESSAGE.GOAL_SETTING_IN_USE', { name, users: [...goals].join(', ') });
		return false;
	}
}
