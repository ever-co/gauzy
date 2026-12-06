import { NgModule } from '@angular/core';
import {
	NbButtonModule,
	NbCardModule,
	NbDialogModule,
	NbIconModule,
	NbSelectModule,
	NbSpinnerModule,
	NbTooltipModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import {
	GauzyFiltersModule,
	LineChartModule,
	NoDataMessageModule,
	ProgressStatusModule,
	ProjectColumnViewModule,
	SharedModule,
	TableComponentsModule,
	ViewTimeLogModalModule
} from '@gauzy/ui-core/shared';
import { ProjectBudgetsReportRoutingModule } from './project-budgets-report-routing.module';
import { ProjectBudgetsReportComponent } from './project-budgets-report/project-budgets-report.component';
import { ProjectBudgetDetailsComponent } from './project-budget-details/project-budget-details.component';

@NgModule({
	declarations: [ProjectBudgetsReportComponent, ProjectBudgetDetailsComponent],
	imports: [
		ProjectBudgetsReportRoutingModule,
		SharedModule,
		TranslatePipe,
		NbButtonModule,
		NbIconModule,
		NbSpinnerModule,
		NbCardModule,
		NbDialogModule.forChild(),
		NbSelectModule,
		NbTooltipModule,
		LineChartModule,
		ProgressStatusModule,
		GauzyFiltersModule,
		ProjectColumnViewModule,
		NoDataMessageModule,
		TableComponentsModule,
		ViewTimeLogModalModule
	]
})
export class ProjectBudgetsReportModule {}
