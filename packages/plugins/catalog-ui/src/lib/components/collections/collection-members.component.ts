import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { map, Observable, switchMap } from 'rxjs';
import { ID } from '@gauzy/contracts';
import { CatalogChange, catalogRead } from '../../common/catalog-request';
import { ICatalogItem, ICatalogVariant, ICollectionProduct, ICollectionVariant } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { CatalogThumbComponent } from '../shared/catalog-thumb.component';
import { IPicked, ItemPickerComponent } from '../shared/item-picker.component';
import { moved } from '../shared/order';
import { OrderButtonsComponent } from '../shared/order-buttons.component';
import { variantLabel } from '../shared/variant-label';

/** A collection holds whole items and single variants, each kind in a list and an order of its own. */
export type MemberKind = 'products' | 'variants';

/** One row of the set, of either kind. */
interface IMember {
	/** The item, or the variant. */
	id: ID;
	productId: ID | undefined;
	code: string;
	variant?: ICatalogVariant;
}

interface IMemberRow {
	id: ID;
	name: string;
	/** The code of an item; what tells a variant from its siblings. */
	detail: string;
	imageUrl: string | null;
}

/** The items, or the variants, somebody put into a collection, in the order the collection shows them. */
@Component({
	selector: 'ngx-collection-members',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogNoticeComponent,
		CatalogRefusedComponent,
		CatalogThumbComponent,
		ItemPickerComponent,
		OrderButtonsComponent,
		TranslatePipe
	],
	templateUrl: './collection-members.component.html',
	styleUrl: './collection-members.component.scss'
})
export class CollectionMembersComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);

	readonly collectionId = input.required<ID>();
	readonly kind = input.required<MemberKind>();
	readonly mayEdit = input(false);

	protected readonly read = catalogRead<IMember[]>();
	protected readonly change = new CatalogChange();
	private readonly items = catalogRead<ICatalogItem[]>();
	private readonly itemsById = computed(() => new Map((this.items.answer() ?? []).map((item) => [item.id, item])));

	protected readonly rows = computed(() => (this.read.answer() ?? []).map((member) => this.rowOf(member)));
	protected readonly taken = computed(() => this.rows().map(({ id }) => id));

	constructor() {
		effect(() => {
			this.collectionId();
			this.kind();
			untracked(() => {
				this.read.clear();
				this.change.forget();
				this.load();
			});
		});
	}

	protected load(): void {
		this.items.start(this.lists.items());
		this.read.start(this.members(this.collectionId()));
	}

	protected add({ item, variant }: IPicked): void {
		const id = this.kind() === 'variants' ? variant?.id : item.id;
		if (id) this.rewrite((ids) => (ids.includes(id) ? ids : [...ids, id]));
	}

	protected move({ id }: IMemberRow, step: -1 | 1): void {
		this.rewrite((ids) => moved(ids, ids.indexOf(id), step));
	}

	protected remove({ id: removed }: IMemberRow): void {
		this.rewrite((ids) => ids.filter((id) => id !== removed));
	}

	/** The set is read again before it is written whole, so what somebody else added meanwhile stays. */
	private rewrite(next: (ids: ID[]) => ID[]): void {
		const collectionId = this.collectionId();
		const request = this.members(collectionId).pipe(
			switchMap((members) => this.replaced(collectionId, next(members.map(({ id }) => id))))
		);
		this.change.run(request, (members) => {
			if (this.collectionId() === collectionId) this.read.answer.set(members);
		});
	}

	private members(collectionId: ID): Observable<IMember[]> {
		return this.kind() === 'variants'
			? this.api.collectionVariants(collectionId).pipe(map(variantMembers))
			: this.api.collectionProducts(collectionId).pipe(map(productMembers));
	}

	private replaced(collectionId: ID, ids: ID[]): Observable<IMember[]> {
		return this.kind() === 'variants'
			? this.api.replaceCollectionVariants(collectionId, ids).pipe(map(variantMembers))
			: this.api.replaceCollectionProducts(collectionId, ids).pipe(map(productMembers));
	}

	private rowOf({ id, productId, code, variant }: IMember): IMemberRow {
		const item = productId ? this.itemsById().get(productId) : undefined;
		const label = variantLabel(variant);
		return {
			id,
			name: item?.name || code || label,
			detail: this.kind() === 'variants' ? label : (item?.code ?? code),
			imageUrl: variant?.image?.thumbUrl || variant?.image?.fullUrl || item?.imageUrl || null
		};
	}
}

function inOrder<T extends { position: number }>(rows: readonly T[]): T[] {
	return [...rows].sort((a, b) => a.position - b.position);
}

function productMembers(rows: ICollectionProduct[]): IMember[] {
	return inOrder(rows).map(({ productId, product }) => ({ id: productId, productId, code: product?.code ?? '' }));
}

function variantMembers(rows: ICollectionVariant[]): IMember[] {
	return inOrder(rows).map(({ variantId, variant }) => ({
		id: variantId,
		productId: variant?.productId,
		code: '',
		variant
	}));
}
