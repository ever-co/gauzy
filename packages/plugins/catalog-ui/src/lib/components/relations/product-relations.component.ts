import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { forkJoin, Observable, of, switchMap, tap } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { catalogChange, catalogRead } from '../../common/catalog-request';
import { ICatalogItem, IProductRelation, ProductRelationType } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogListsService } from '../../services/catalog-lists.service';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';
import { CatalogThumbComponent } from '../shared/catalog-thumb.component';
import { IPicked, ItemPickerComponent } from '../shared/item-picker.component';
import { moved } from '../shared/order';
import { OrderButtonsComponent } from '../shared/order-buttons.component';

const TYPES: readonly ProductRelationType[] = Object.values(ProductRelationType);

const TYPE_KEYS: Readonly<Record<ProductRelationType, string>> = {
	[ProductRelationType.RELATED]: 'CATALOG.RELATIONS.TYPE.RELATED',
	[ProductRelationType.UPSELL]: 'CATALOG.RELATIONS.TYPE.UPSELL',
	[ProductRelationType.CROSS_SELL]: 'CATALOG.RELATIONS.TYPE.CROSS_SELL',
	[ProductRelationType.ACCESSORY]: 'CATALOG.RELATIONS.TYPE.ACCESSORY',
	[ProductRelationType.SPARE_PART]: 'CATALOG.RELATIONS.TYPE.SPARE_PART'
};

interface IRelationRow {
	relation: IProductRelation;
	name: string;
	code: string;
	imageUrl: string | null;
}

interface IRelationGroup {
	type: ProductRelationType;
	titleKey: string;
	rows: IRelationRow[];
}

/**
 * The items an item leads to: related ones, better ones, ones bought with it, accessories and spare parts, each kind
 * in its own order. A link goes one way: the other item does not lead back.
 */
@Component({
	selector: 'ngx-product-relations',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogNoticeComponent,
		CatalogRefusedComponent,
		CatalogThumbComponent,
		ItemPickerComponent,
		NbSelectModule,
		OrderButtonsComponent,
		TranslatePipe
	],
	templateUrl: './product-relations.component.html',
	styleUrl: './product-relations.component.scss'
})
export class ProductRelationsComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);
	private readonly context = inject(CatalogContextService);

	readonly productId = input.required<ID>();

	protected readonly types = TYPES;
	protected readonly typeKeys = TYPE_KEYS;
	protected readonly mayEdit = this.context.may(PermissionsEnum.PRODUCTS_EDIT);
	protected readonly read = catalogRead<IProductRelation[]>();
	protected readonly change = catalogChange();
	/** The kind of the next link. */
	protected readonly type = signal(ProductRelationType.RELATED);

	private readonly items = catalogRead<ICatalogItem[]>();
	private readonly itemsById = computed(() => new Map((this.items.answer() ?? []).map((item) => [item.id, item])));

	protected readonly groups = computed<IRelationGroup[]>(() =>
		TYPES.map((type) => ({ type, titleKey: TYPE_KEYS[type], rows: this.rowsOf(type) })).filter(
			({ rows }) => rows.length
		)
	);

	/** The item itself and those it leads to already in the chosen kind. */
	protected readonly taken = computed(() => [
		this.productId(),
		...this.relationsOf(this.type()).map(({ relatedProductId }) => relatedProductId)
	]);

	constructor() {
		effect(() => {
			this.productId();
			untracked(() => {
				this.read.clear();
				this.change.forget();
				this.load();
			});
		});
	}

	protected load(): void {
		this.items.start(this.lists.items());
		this.read.start(this.api.relations(this.productId()));
	}

	protected add({ item }: IPicked): void {
		const scope = this.context.scope();
		if (!scope) return;
		const last = this.relationsOf(this.type()).at(-1);
		this.write((productId) =>
			this.api.createRelation(scope, {
				productId,
				relatedProductId: item.id,
				type: this.type(),
				position: last ? last.position + 1 : 0
			})
		);
	}

	protected move(type: ProductRelationType, index: number, step: -1 | 1): void {
		const next = moved(this.relationsOf(type), index, step);
		// Only the ones whose place is not the one they have are written.
		const writes = next
			.map((relation, position) => ({ relation, position }))
			.filter(({ relation, position }) => relation.position !== position)
			.map(({ relation, position }) => this.api.moveRelation(relation.id, position));
		this.write(() => (writes.length ? forkJoin(writes) : of(null)));
	}

	protected remove({ relation }: IRelationRow): void {
		this.write(() => this.api.deleteRelation(relation.id));
	}

	/** Makes the change and shows what the API holds after it, also when only a part of it was made. */
	private write(request: (productId: ID) => Observable<unknown>): void {
		const productId = this.productId();
		const relations = request(productId).pipe(
			tap({ error: () => this.load() }),
			switchMap(() => this.api.relations(productId))
		);
		this.change.run(relations, (rows) => {
			if (this.productId() === productId) this.read.answer.set(rows);
		});
	}

	private relationsOf(type: ProductRelationType): IProductRelation[] {
		return (this.read.answer() ?? [])
			.filter((relation) => relation.type === type)
			.sort((a, b) => a.position - b.position);
	}

	private rowsOf(type: ProductRelationType): IRelationRow[] {
		return this.relationsOf(type).map((relation) => {
			const item = this.itemsById().get(relation.relatedProductId);
			const code = item?.code ?? relation.relatedProduct?.code ?? '';
			return { relation, name: item?.name ?? code, code, imageUrl: item?.imageUrl ?? null };
		});
	}
}
