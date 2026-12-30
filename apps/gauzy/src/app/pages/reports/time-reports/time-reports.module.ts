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
import {
	DailyGridModule,
	DailyStatisticsModule,
	GauzyFiltersModule,
	LineChartModule,
	ProjectColumnViewModule,
	SharedModule,
	ViewTimeLogModalModule
} from '@gauzy/ui-core/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { BaseChartDirective } from 'ng2-charts';
import { TimeReportsRoutingModule } from './time-reports-routing.module';
import { TimeReportsComponent } from './time-reports/time-reports.component';
import { TimeActivityDetailsComponent } from './time-activity-details/time-activity-details.component';
import { TimeActivityChartComponent } from './time-activity-chart/time-activity-chart.component';

@NgModule({
	declarations: [TimeReportsComponent, TimeActivityDetailsComponent, TimeActivityChartComponent],
	imports: [
		NbButtonModule,
		NbCardModule,
		NbDialogModule.forChild(),
		NbIconModule,
		NbSelectModule,
		NbSpinnerModule,
		NbTooltipModule,
		TranslatePipe,
		SharedModule,
		DailyGridModule,
		DailyStatisticsModule,
		TimeReportsRoutingModule,
		GauzyFiltersModule,
		BaseChartDirective,
		LineChartModule,
		ProjectColumnViewModule,
		ViewTimeLogModalModule
	]
})
export class TimeReportsModule {}
