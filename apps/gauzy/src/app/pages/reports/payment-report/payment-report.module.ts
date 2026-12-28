import { NgModule } from '@angular/core';
import { NbButtonModule, NbIconModule, NbSpinnerModule, NbCardModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import {
	ContactSelectModule,
	CurrencyModule,
	GauzyFiltersModule,
	LineChartModule,
	PaymentReportGridModule,
	SharedModule
} from '@gauzy/ui-core/shared';
import { PaymentReportRoutingModule } from './payment-report-routing.module';
import { PaymentReportComponent } from './payment-report/payment-report.component';

@NgModule({
	declarations: [PaymentReportComponent],
	imports: [
		PaymentReportRoutingModule,
		SharedModule,
		TranslatePipe,
		NbButtonModule,
		NbIconModule,
		NbSpinnerModule,
		NbCardModule,
		NbSelectModule,
		LineChartModule,
		PaymentReportGridModule,
		GauzyFiltersModule,
		ContactSelectModule,
		CurrencyModule
	]
})
export class PaymentReportModule {}
