import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { GoalSettingsRoutingModule } from './goal-settings-routing.module';
import { GoalSettingsComponent } from './goal-settings.component';
import {
	NbCardModule,
	NbIconModule,
	NbButtonModule,
	NbSelectModule,
	NbDatepickerModule,
	NbInputModule,
	NbDialogModule,
	NbListModule,
	NbTabsetModule,
	NbCheckboxModule,
	NbToggleModule,
	NbFormFieldModule,
	NbSpinnerModule,
	NbTooltipModule
} from '@nebular/theme';
import { EditTimeFrameComponent } from './edit-time-frame/edit-time-frame.component';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import {
	SmartDataViewLayoutModule,
	CardGridModule,
	EmployeeMultiSelectModule,
	GoalCustomUnitModule,
	GoalTemplatesModule,
	RecordViewModule,
	SharedModule
} from '@gauzy/ui-core/shared';
import { EditKpiComponent } from './edit-kpi/edit-kpi.component';
import { EditGoalTemplateComponent } from './edit-goal-template/edit-goal-template.component';
import { EditKpiTemplateComponent } from './edit-kpi-template/edit-kpi-template.component';
import { ActionsFitDirective } from './actions-fit.directive';
import { GoalTemplateViewPageComponent } from './goal-template-view/goal-template-view-page.component';
import { TimeFrameViewPageComponent } from './time-frame-view/time-frame-view-page.component';
import { KpiViewPageComponent } from './kpi-view/kpi-view-page.component';
import { KpiTemplateViewPageComponent } from './kpi-template-view/kpi-template-view-page.component';
import { GoalProgressComponent } from '../goals/goal-progress/goal-progress.component';
import { GoalTemplateSelectModule } from '../goals/goal-template-select/goal-template-select.module';
import { GoalSettingsGuideComponent } from './goal-settings-guide/goal-settings-guide.component';

@NgModule({
	declarations: [
		GoalSettingsComponent,
		EditTimeFrameComponent,
		EditKpiComponent,
		EditGoalTemplateComponent,
		EditKpiTemplateComponent,
		GoalSettingsGuideComponent,
		GoalTemplateViewPageComponent,
		TimeFrameViewPageComponent,
		KpiViewPageComponent,
		KpiTemplateViewPageComponent,
		ActionsFitDirective
	],
	imports: [
		CommonModule,
		NbCardModule,
		NbIconModule,
		ReactiveFormsModule,
		NbButtonModule,
		NbSelectModule,
		NbDatepickerModule,
		NbInputModule,
		NbDatepickerModule,
		NbTooltipModule,
		GoalSettingsRoutingModule,
		NbListModule,
		EmployeeMultiSelectModule,
		SharedModule,
		NbTabsetModule,
		CardGridModule,
		NbCheckboxModule,
		NbToggleModule,
		GoalCustomUnitModule,
		GoalTemplatesModule,
		GoalTemplateSelectModule,
		GoalProgressComponent,
		RecordViewModule,
		NbFormFieldModule,
		NbSpinnerModule,
		NbDialogModule.forChild(),
		TranslatePipe,
		SmartDataViewLayoutModule
	]
})
export class GoalSettingsModule {}
