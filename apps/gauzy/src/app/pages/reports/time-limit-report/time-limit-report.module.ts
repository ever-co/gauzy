import { NgModule } from '@angular/core';
import {
	NbButtonModule,
	NbCardModule,
	NbDialogModule,
	NbIconModule,
	NbSelectModule,
	NbSpinnerModule,
	NbToggleModule,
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
	ViewTimeLogModalModule
} from '@gauzy/ui-core/shared';
import { TimeLimitReportRoutingModule } from './time-limit-report-routing.module';
import { TimeLimitReportComponent } from './time-limit-report/time-limit-report.component';
import { TimeLimitDetailsComponent } from './time-limit-details/time-limit-details.component';

@NgModule({
	declarations: [TimeLimitReportComponent, TimeLimitDetailsComponent],
	imports: [
		TimeLimitReportRoutingModule,
		SharedModule,
		TranslatePipe,
		NbButtonModule,
		NbIconModule,
		NbSpinnerModule,
		NbCardModule,
		NbDialogModule.forChild(),
		NbSelectModule,
		NbToggleModule,
		NbTooltipModule,
		LineChartModule,
		ProgressStatusModule,
		GauzyFiltersModule,
		ProjectColumnViewModule,
		NoDataMessageModule,
		ViewTimeLogModalModule
	]
})
export class TimeLimitReportModule {}
