import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { IGoalTemplate } from '@gauzy/contracts';
import { GoalTemplatesService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { GoalTemplateSelectComponent } from '../../goals/goal-template-select/goal-template-select.component';
import { EditGoalTemplateComponent } from '../edit-goal-template/edit-goal-template.component';
import { GoalSettingsRecordPage } from '../goal-settings-record-page';
import {
	buildKeyResultRows,
	categoryKeyOf,
	countCreatedKpis,
	countKeyResultTypes,
	IKeyResultTemplateRow,
	IKeyResultTypeCount,
	IRelatedTemplate,
	levelKeyOf,
	RELATED_TEMPLATES_SHOWN,
	relatedTemplates
} from './goal-template-view';

/**
 * A goal template on its own page, `/pages/goals/settings/template/:id`: its name and key figures, its key results
 * and how each is measured, the other templates of its category, what using it creates, and when it was created.
 *
 * A user who may edit goals uses the template, edits, archives or deletes it from here, with the dialogs the lists
 * use.
 */
@Component({
	selector: 'ga-goal-template-view-page',
	templateUrl: './goal-template-view-page.component.html',
	styleUrls: ['../goal-settings-record-page.scss'],
	changeDetection: ChangeDetectionStrategy.OnPush,
	standalone: false
})
export class GoalTemplateViewPageComponent extends GoalSettingsRecordPage<IGoalTemplate> {
	private readonly goalTemplatesService = inject(GoalTemplatesService);

	protected readonly path = 'template';

	levelKey: string | null = null;
	categoryKey: string | null = null;
	keyResults: IKeyResultTemplateRow[] = [];
	/** How many key results go to a target value; the others are either done or not. */
	measuredCount = 0;
	typeCounts: IKeyResultTypeCount[] = [];
	/** KPIs that using the template creates. */
	kpiCount = 0;
	/** The other templates of its category: the ones listed, and how many there are. */
	related: IRelatedTemplate[] = [];
	relatedCount = 0;

	/** Creates an objective from the template, with the goals page's dialog, then opens that page. */
	async use(): Promise<void> {
		const { record, organization } = this;
		if (!record || this.busy) {
			return;
		}
		const isCurrent = this.currentLoad();
		const dialog = this.dialogService.open(GoalTemplateSelectComponent, {
			context: { orgId: organization.id, orgName: organization.name, preset: record }
		});
		if ((await firstValueFrom(dialog.onClose)) && isCurrent()) {
			await this.router.navigateByUrl('/pages/goals');
		}
	}

	/** Edits the template and its key results in the list's dialog, then reads it again. */
	async edit(): Promise<void> {
		if (!this.record || this.busy) {
			return;
		}
		const isCurrent = this.currentLoad();
		const dialog = this.dialogService.open(EditGoalTemplateComponent, {
			context: { goalTemplate: this.record },
			closeOnBackdropClick: false,
			closeOnEsc: false
		});
		if ((await firstValueFrom(dialog.onClose)) && isCurrent()) {
			await this.load(true);
		}
	}

	/** Archives the template, once confirmed, and goes back to the list, whose archived records bring it back. */
	async archive(): Promise<void> {
		const { record } = this;
		if (
			!record ||
			this.busy ||
			!(await this.confirmArchive('GOALS_PAGE.SETTINGS.ARCHIVE_TEMPLATE_TITLE'))
		) {
			return;
		}
		await this.remove(async () => {
			await this.goalTemplatesService.archiveGoalTemplate(record.id);
			this.toastrService.success('TOASTR.MESSAGE.GOAL_SETTING_ARCHIVED', { name: record.name });
		});
	}

	/** Deletes the template and its key results, once confirmed, and goes back to the list. */
	async delete(): Promise<void> {
		const { record } = this;
		if (
			!record ||
			this.busy ||
			!(await this.confirmDelete(
				'GOALS_PAGE.SETTINGS.DELETE_TEMPLATE_TITLE',
				'GOALS_PAGE.SETTINGS.DELETE_TEMPLATE_CONFIRMATION'
			))
		) {
			return;
		}
		await this.remove(async () => {
			await this.goalTemplatesService.deleteGoalTemplate(record.id);
			this.toastrService.success('TOASTR.MESSAGE.GOAL_TEMPLATE_DELETED', { name: record.name });
		});
	}

	protected async read(scope: IRecordViewScope): Promise<IGoalTemplate[]> {
		const { items } = await this.goalTemplatesService.getAllGoalTemplates({ ...scope });
		return items ?? [];
	}

	protected describe(template: IGoalTemplate): void {
		this.levelKey = levelKeyOf(template);
		this.categoryKey = categoryKeyOf(template);
		this.keyResults = buildKeyResultRows(template, this.translateService.getCurrentLang() || 'en');
		this.measuredCount = this.keyResults.filter(({ to }) => to !== null).length;
		this.typeCounts = countKeyResultTypes(this.keyResults);
		this.kpiCount = countCreatedKpis(template);

		const related = relatedTemplates(template, this.records);
		this.related = related.slice(0, RELATED_TEMPLATES_SHOWN);
		this.relatedCount = related.length;
	}
}
