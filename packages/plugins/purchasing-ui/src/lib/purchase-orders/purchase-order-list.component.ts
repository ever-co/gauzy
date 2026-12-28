import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbCardModule, NbIconModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { of } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { dueDateShown } from '@gauzy/ui-core/common';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { PURCHASE_ORDERS_LINK } from '../purchasing-ui.constants';
import { PURCHASE_ORDER_STATUSES, PurchaseOrder, PurchasingChoice } from '../purchasing-ui.types';
import { PagedList } from '../services/paged-list';
import { PurchaseOrderFilter, PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingCatalogService } from '../services/purchasing-catalog.service';
import { PurchasingContextService } from '../services/purchasing-context.service';
import { PurchasingLoadStateComponent } from '../components/purchasing-load-state.component';
import { PurchasingMoneyPipe } from '../components/purchasing-money.pipe';
import { PurchasingPagerComponent } from '../components/purchasing-pager.component';
import { PurchasingPickerComponent } from '../components/purchasing-picker.component';
import { PurchasingStatusComponent } from '../components/purchasing-status.component';

const NO_FILTER: PurchaseOrderFilter = { number: '', status: null, vendorId: null };

/** Purchasing → Purchase orders (`/pages/purchasing/purchase-orders`): the organization's orders, newest first. */
@Component({
	selector: 'ngx-purchase-order-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbButtonModule,
		NbCardModule,
		NbIconModule,
		NbInputModule,
		NbSelectModule,
		PurchasingLoadStateComponent,
		PurchasingMoneyPipe,
		PurchasingPagerComponent,
		PurchasingPickerComponent,
		PurchasingStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './purchase-order-list.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class PurchaseOrderListComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = PURCHASE_ORDERS_LINK;
	readonly statuses = PURCHASE_ORDER_STATUSES;
	readonly dayShown = dueDateShown;
	readonly canCreate = computed(() => this.context.can(PermissionsEnum.PURCHASE_ORDERS_CREATE));
	readonly vendors = signal<PurchasingChoice[]>([]);

	private organizationId?: ID;
	readonly list = new PagedList<PurchaseOrder, PurchaseOrderFilter>(
		(filter, page) => this.api.orders({ ...filter, organizationId: this.organizationId }, page),
		NO_FILTER,
		this.destroyRef
	);

	ngOnInit(): void {
		this.context.scope$
			.pipe(
				tap((scope) => {
					this.organizationId = scope.organizationId;
					this.vendors.set([]);
					this.list.reset();
				}),
				// Without the vendors the list still works, only its vendor filter stays empty.
				switchMap((scope) => this.catalog.vendors(scope).pipe(catchError(() => of([])))),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((vendors) => this.vendors.set(vendors));
	}
}
