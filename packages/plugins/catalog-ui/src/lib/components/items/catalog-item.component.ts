import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NbIconModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { map } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { CATALOG_ITEMS_PATH, CATALOG_LINK, INVENTORY_LINK } from '../../catalog-ui.constants';
import { catalogRead } from '../../common/catalog-request';
import { ICatalogItem, ICatalogVariant } from '../../models/catalog.model';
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
	private readonly context = inject(CatalogContextService);
	private readonly lists = inject(CatalogListsService);

	protected readonly itemsLink = `${CATALOG_LINK}/${CATALOG_ITEMS_PATH}`;
	protected readonly notSoldHints = NOT_SOLD_HINT_KEYS;
	protected readonly inventoryLink = `${INVENTORY_LINK}/edit`;
	protected readonly mayEditInventory = this.context.may(PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT);

	protected readonly productId = toSignal(
		inject(ActivatedRoute).paramMap.pipe(map((params) => params.get('productId') as ID)),
		{ requireSync: true }
	);
	protected readonly item = catalogRead<ICatalogItem>();
	protected readonly variants = catalogRead<ICatalogVariant[]>();
	/** Its variants can be read without the permission to view the inventory, and say whose item it is. */
	private readonly isOfOther = computed(() => {
		const organizationId = this.context.organizationId();
		return !!this.variants
			.answer()
			?.some((variant) => (variant.organizationId ?? organizationId) !== organizationId);
	});
	/**
	 * The item the panels are about. Without the permission to view the inventory it has no name here, and the panels
	 * work all the same, once its variants say that it belongs to the organization.
	 */
	protected readonly shownId = computed<ID | null>(() => {
		const item = this.item.answer();
		if (item) return item.id;
		const isNameless = this.item.refusal() === 'permission';
		return isNameless && this.variants.answer()?.length && !this.isOfOther() ? this.productId() : null;
	});
	protected readonly refusal = computed(() =>
		this.item.refusal() === 'permission' && this.isOfOther() ? 'missing' : this.item.refusal()
	);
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
			// The header changes the organization without leaving the page, and the item belongs to the one before.
			this.context.scope();
			untracked(() => {
				this.item.clear();
				this.variants.clear();
				this.openVariant.set(null);
				this.load();
			});
		});
	}

	protected load(): void {
		const scope = this.context.scope();
		if (!scope) return;
		this.item.start(this.api.item(scope, this.productId(), this.lists.language));
		this.loadVariants();
	}

	protected loadVariants(): void {
		this.variants.start(this.api.variants(this.productId()));
	}

	protected toggle({ id }: ICatalogVariant): void {
		this.openVariant.update((open) => (open === id ? null : id));
	}
}
