import { inject, NgModule } from '@angular/core';
import { ResolveFn, Routes, RouterModule } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { GoalSettingsComponent } from './goal-settings.component';
import { TITLE_KEY } from './goal-settings-record-page';
import { GoalTemplateViewPageComponent } from './goal-template-view/goal-template-view-page.component';
import { TimeFrameViewPageComponent } from './time-frame-view/time-frame-view-page.component';
import { KpiViewPageComponent } from './kpi-view/kpi-view-page.component';
import { KpiTemplateViewPageComponent } from './kpi-template-view/kpi-template-view-page.component';

/**
 * The tab title of a page, in the viewer's language. The page translates it again when the language changes, and puts
 * the previous one back when it is left.
 */
const pageTitle: ResolveFn<string> = (route) => inject(TranslateService).get(route.data[TITLE_KEY]);

const pageData = (titleKey: string) => ({
	selectors: { project: false, team: false, employee: false, date: false },
	[TITLE_KEY]: titleKey
});

const routes: Routes = [
	{ path: '', component: GoalSettingsComponent },
	// One KPI / time frame / template, full width: where the settings drawer's "expand to full width" icon leads.
	{
		path: 'kpi/:id',
		title: pageTitle,
		component: KpiViewPageComponent,
		data: pageData('GOALS_PAGE.SETTINGS.KPI')
	},
	{
		path: 'time-frame/:id',
		title: pageTitle,
		component: TimeFrameViewPageComponent,
		data: pageData('GOALS_PAGE.TIME_FRAME')
	},
	{
		path: 'template/:id',
		title: pageTitle,
		component: GoalTemplateViewPageComponent,
		data: pageData('GOALS_PAGE.SETTINGS.TEMPLATE')
	},
	{
		path: 'kpi-template/:id',
		title: pageTitle,
		component: KpiTemplateViewPageComponent,
		data: pageData('GOALS_PAGE.SETTINGS.KPI_TEMPLATE')
	}
];

@NgModule({
	imports: [RouterModule.forChild(routes)],
	exports: [RouterModule]
})
export class GoalSettingsRoutingModule {}
