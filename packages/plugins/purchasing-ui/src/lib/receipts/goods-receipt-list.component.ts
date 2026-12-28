import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { NbCardModule, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { of } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { DateFormatPipe } from '@gauzy/ui-core/shared';
import { GOODS_RECEIPTS_LINK, PURCHASE_ORDERS_LINK } from '../purchasing-ui.constants';
import { GOODS_RECEIPT_STATUSES, GoodsReceipt, PurchasingChoice } from '../purchasing-ui.types';
import { PagedList } from '../services/paged-list';
import { GoodsReceiptFilter, PurchasingApiService } from '../services/purchasing-api.service';
import { PurchasingCatalogService } from '../services/purchasing-catalog.service';
import { PurchasingContextService } from '../services/purchasing-context.service';
import { PurchasingLoadStateComponent } from '../components/purchasing-load-state.component';
import { PurchasingPagerComponent } from '../components/purchasing-pager.component';
import { PurchasingPickerComponent } from '../components/purchasing-picker.component';
import { PurchasingStatusComponent } from '../components/purchasing-status.component';

const NO_FILTER: GoodsReceiptFilter = { number: '', status: null, warehouseId: null };

/** Purchasing → Goods receipts (`/pages/purchasing/receipts`): what arrived, latest delivery first. */
@Component({
	selector: 'ngx-goods-receipt-list',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		DateFormatPipe,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		PurchasingLoadStateComponent,
		PurchasingPagerComponent,
		PurchasingPickerComponent,
		PurchasingStatusComponent,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './goods-receipt-list.component.html',
	styleUrl: '../purchasing-ui.scss'
})
export class GoodsReceiptListComponent implements OnInit {
	private readonly api = inject(PurchasingApiService);
	private readonly catalog = inject(PurchasingCatalogService);
	private readonly context = inject(PurchasingContextService);
	private readonly destroyRef = inject(DestroyRef);

	readonly link = GOODS_RECEIPTS_LINK;
	readonly ordersLink = PURCHASE_ORDERS_LINK;
	readonly statuses = GOODS_RECEIPT_STATUSES;
	readonly canSeeOrders = computed(() => this.context.can(PermissionsEnum.PURCHASE_ORDERS_VIEW));
	readonly warehouses = signal<PurchasingChoice[]>([]);

	private organizationId?: ID;
	readonly list = new PagedList<GoodsReceipt, GoodsReceiptFilter>(
		(filter, page) => this.api.receipts({ ...filter, organizationId: this.organizationId }, page),
		NO_FILTER,
		this.destroyRef
	);

	ngOnInit(): void {
		this.context.scope$
			.pipe(
				tap((scope) => {
					this.organizationId = scope.organizationId;
					this.warehouses.set([]);
					this.list.reset();
				}),
				// Without the locations the list still works, only its location filter stays empty.
				switchMap((scope) => this.catalog.warehouses(scope).pipe(catchError(() => of([])))),
				takeUntilDestroyed(this.destroyRef)
			)
			.subscribe((warehouses) => this.warehouses.set(warehouses));
	}
}
