import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { CATALOG_ITEMS_PATH, CATALOG_LINK, INVENTORY_LINK } from '../../catalog-ui.constants';
import { catalogRead } from '../../common/catalog-request';
import { ICatalogItem, ICatalogVariant, IChannelPublication } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { ProductPublicationComponent } from '../publication/product-publication.component';
import { VariantPublicationComponent } from '../publication/variant-publication.component';
import { ProductRelationsComponent } from '../relations/product-relations.component';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogThumbComponent } from '../shared/catalog-thumb.component';
import { variantLabel } from '../shared/variant-label';
import { VariantMediaComponent } from '../variant-media/variant-media.component';
import { VariantTagsComponent } from '../variant-tags/variant-tags.component';
import { NOT_SOLD_HINT_KEYS } from './not-sold';

/** One item: where it is sold, the items it leads to, and the channels, images and tags of each of its variants. */
@Component({
	selector: 'ngx-catalog-item',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogNoticeComponent,
		CatalogThumbComponent,
		NbIconModule,
		ProductPublicationComponent,
		ProductRelationsComponent,
		RouterLink,
		TranslatePipe,
		VariantMediaComponent,
		VariantPublicationComponent,
		VariantTagsComponent
	],
	templateUrl: './catalog-item.component.html',
	styleUrl: './catalog-item.component.scss'
})
export class CatalogItemComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);

	protected readonly itemsLink = `${CATALOG_LINK}/${CATALOG_ITEMS_PATH}`;
	protected readonly notSoldHints = NOT_SOLD_HINT_KEYS;
	protected readonly inventoryLink = `${INVENTORY_LINK}/edit`;
	protected readonly mayEditInventory = inject(CatalogContextService).may(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT);

	protected readonly productId = toSignal(
		inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('productId') as ID)),
		{ requireSync: true }
	);
	protected readonly item = catalogRead<ICatalogItem>();
	protected readonly variants = catalogRead<ICatalogVariant[]>();
	/** Where the item is sold, kept by its own panel for the variants that follow it. */
	protected readonly publications = signal<readonly IChannelPublication[]>([]);
	/** The variant whose panels are open; one at a time, so a page of many variants stays readable. */
	protected readonly openVariant = signal<ID | null>(null);

	protected readonly variantRows = computed(() =>
		(this.variants.answer() ?? []).map((variant, index) => ({
			variant,
			label: variantLabel(variant) || `#${index + 1}`,
			imageUrl: variant.image?.thumbUrl || variant.image?.fullUrl || this.item.answer()?.imageUrl || null
		}))
	);

	constructor() {
		effect(() => {
			this.productId();
			untracked(() => {
				this.item.clear();
				this.variants.clear();
				this.publications.set([]);
				this.openVariant.set(null);
				this.load();
			});
		});
	}

	protected load(): void {
		this.item.start(this.api.item(this.productId(), this.lists.language));
		this.loadVariants();
	}

	protected loadVariants(): void {
		this.variants.start(this.api.variants(this.productId()));
	}

	protected toggle({ id }: ICatalogVariant): void {
		this.openVariant.update((open) => (open === id ? null : id));
	}
}
