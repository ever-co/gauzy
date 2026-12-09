import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ID, IGoalKPITemplate } from '@gauzy/contracts';
import { GoalTemplatesService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { EditKpiTemplateComponent } from '../edit-kpi-template/edit-kpi-template.component';
import { formatValue } from '../goal-settings-format';
import { GoalSettingsRecordPage } from '../goal-settings-record-page';
import { metricKeyOf, operatorKeyOf } from '../kpi-view/kpi-view';
import {
	buildKpiTemplateUseRows,
	IKpiTemplateUseRow,
	IKpiTemplateWithUses,
	IOtherKpiTemplate,
	loadKpiTemplates,
	loadKpiTemplateUses,
	OTHER_KPI_TEMPLATES_SHOWN,
	otherKpiTemplates,
	usersOf
} from './kpi-template-view';

/**
 * A KPI template on its own page, `/pages/goals/settings/kpi-template/:id`: its name, description and values, the key
 * results of the goal templates it measures, the other KPI templates, and when it was created. It states no progress:
 * a template only says what a KPI will start from and go to.
 *
 * A user who may edit goals edits, archives or deletes it from here, with the dialogs the list uses.
 */
@Component({
	selector: 'ga-kpi-template-view-page',
	templateUrl: './kpi-template-view-page.component.html',
	// The KPI page's headline, and the time frame page's notice.
	styleUrls: [
		'../goal-settings-record-page.scss',
		'../time-frame-view/time-frame-view-page.component.scss',
		'../kpi-view/kpi-view-page.component.scss'
	],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class KpiTemplateViewPageComponent extends GoalSettingsRecordPage<IKpiTemplateWithUses> {
	private readonly goalTemplatesService = inject(GoalTemplatesService);

	protected readonly path = 'kpi-template';

	current: string | null = null;
	target: string | null = null;
	metricKey: string | null = null;
	operatorKey: string | null = null;
	/** The key results of the goal templates it measures. */
	uses: IKpiTemplateUseRow[] = [];
	/** They could not be read, which is not to have none. */
	usesFailed = false;
	/** The other KPI templates: the ones listed, and how many there are. */
	others: IOtherKpiTemplate[] = [];
	othersCount = 0;

	/** Edits the KPI template in the list's dialog, then reads it again. */
	async edit(): Promise<void> {
		const { record } = this;
		if (!record || this.busy) {
			return;
		}
		const isCurrent = this.currentLoad();
		const dialog = this.dialogService.open(EditKpiTemplateComponent, {
			context: { kpiTemplate: record },
			closeOnBackdropClick: false,
			closeOnEsc: false
		});
		if ((await firstValueFrom(dialog.onClose)) && isCurrent()) {
			await this.load(true);
		}
	}

	/**
	 * Archives the KPI template, once confirmed and unless key results measure it, and goes back to the list, whose
	 * archived records bring it back.
	 */
	async archive(): Promise<void> {
		const { record } = this;
		if (
			!record ||
			this.busy ||
			!(await this.confirmArchive('GOALS_PAGE.SETTINGS.ARCHIVE_KPI_TEMPLATE_TITLE'))
		) {
			return;
		}
		await this.remove(async () => {
			if (!(await this.isFree(record))) {
				return false;
			}
			await this.goalTemplatesService.archiveGoalKpiTemplate(record.id);
			this.toastrService.success('TOASTR.MESSAGE.GOAL_SETTING_ARCHIVED', { name: record.name });
		});
	}

	/** Deletes the KPI template, once confirmed and unless key results measure it, and goes back to the list. */
	async delete(): Promise<void> {
		const { record } = this;
		if (
			!record ||
			this.busy ||
			!(await this.confirmDelete(
				'GOALS_PAGE.SETTINGS.DELETE_KPI_TEMPLATE_TITLE',
				'GOALS_PAGE.SETTINGS.DELETE_KPI_TEMPLATE_CONFIRMATION'
			))
		) {
			return;
		}
		await this.remove(async () => {
			if (!(await this.isFree(record))) {
				return false;
			}
			await this.goalTemplatesService.deleteGoalKpiTemplate(record.id);
			this.toastrService.success('TOASTR.MESSAGE.KPI_TEMPLATE_DELETED', { name: record.name });
		});
	}

	protected read(scope: IRecordViewScope, id: ID): Promise<IKpiTemplateWithUses[]> {
		return loadKpiTemplates(this.goalTemplatesService, scope, id);
	}

	protected describe(kpiTemplate: IKpiTemplateWithUses): void {
		const locale = this.translateService.getCurrentLang() || 'en';
		this.current = formatValue(kpiTemplate.currentValue, kpiTemplate.unit, locale);
		this.target = formatValue(kpiTemplate.targetValue, kpiTemplate.unit, locale);
		this.metricKey = metricKeyOf(kpiTemplate);
		this.operatorKey = operatorKeyOf(kpiTemplate);
		this.usesFailed = kpiTemplate.uses === null;
		this.uses = buildKpiTemplateUseRows(kpiTemplate, locale);

		const others = otherKpiTemplates(kpiTemplate.id, this.records, locale);
		this.others = others.slice(0, OTHER_KPI_TEMPLATES_SHOWN);
		this.othersCount = others.length;
	}

	/**
	 * Whether no key result measures the KPI template, as of now: the objectives created from its goal template read
	 * it. Says which goal templates they belong to when there are any.
	 */
	private async isFree({ id, name }: IGoalKPITemplate): Promise<boolean> {
		const { id: organizationId, tenantId } = this.organization;
		const users = usersOf(await loadKpiTemplateUses(this.goalTemplatesService, { organizationId, tenantId }, id));
		if (users.length === 0) {
			return true;
		}
		this.toastrService.warning('TOASTR.MESSAGE.GOAL_SETTING_IN_USE', { name, users: users.join(', ') });
		return false;
	}
}
