import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbIconModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID, IPayrollRun, PermissionsEnum } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { PayrollLoadStateComponent } from '../components/payroll-load-state.component';
import { PayrollMoneyPipe } from '../components/payroll-money.pipe';
import { PayrollPagerComponent } from '../components/payroll-pager.component';
import { PayrollStatusComponent } from '../components/payroll-status.component';
import { PAYROLL_RUNS_LINK } from '../payroll-ui.constants';
import { PAYROLL_FREQUENCIES, PAYROLL_RUN_STATUSES } from '../payroll-ui.types';
import { PagedList } from '../services/paged-list';
import { PayrollContextService } from '../services/payroll-context.service';
import { PayrollRunApiService, PayrollRunFilter } from '../services/payroll-run-api.service';
import { RegisterStatisticsCardComponent } from './register-statistics-card.component';

const NO_FILTER: PayrollRunFilter = { status: null, frequency: null, periodStart: '', periodEnd: '' };

/** Payroll → Pay runs (`/pages/payroll/runs`): the organization's runs, the newest period first. */
@Component({
	selector: 'ngx-runs-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbInputModule,
		NbSelectModule,
		PayrollLoadStateComponent,
		PayrollMoneyPipe,
		PayrollPagerComponent,
		PayrollStatusComponent,
		RegisterStatisticsCardComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './runs-list.component.html',
	styleUrl: '../payroll-ui.scss'
})
export class RunsListComponent implements OnInit {
	private readonly api = inject(PayrollRunApiService);
	private readonly context = inject(PayrollContextService);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = PAYROLL_RUNS_LINK;
	readonly statuses = PAYROLL_RUN_STATUSES;
	readonly frequencies = PAYROLL_FREQUENCIES;
	readonly dayShown = dueDateShown;
	readonly canCreate = computed(() => this.context.can(PermissionsEnum.ORG_PAYROLL_EDIT));

	private organizationId: ID;
	readonly list = new PagedList<IPayrollRun, PayrollRunFilter>(
		(filter, page) => this.api.runs(this.organizationId, filter, page),
		NO_FILTER,
		this.destroyRef
	);

	ngOnInit(): void {
		this.context.scope$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(({ organizationId }) => {
			this.organizationId = organizationId;
			this.list.reset();
		});
	}
}
