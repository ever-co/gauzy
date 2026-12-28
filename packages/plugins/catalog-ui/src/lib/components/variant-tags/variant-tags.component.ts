import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID, ITag, PermissionsEnum } from '@gauzy/contracts';
import { TagsColorInputModule } from '@gauzy/ui-core/shared';
import { CatalogChange, catalogRead } from '../../common/catalog-request';
import { IVariantTag } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';

/** The tags of one variant, picked from the organization's tags. They are its own: the item's tags stay as they are. */
@Component({
	selector: 'ngx-variant-tags',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogInactiveDirective,
		CatalogNoticeComponent,
		CatalogRefusedComponent,
		NbButtonModule,
		TagsColorInputModule,
		TranslatePipe
	],
	templateUrl: './variant-tags.component.html',
	styleUrl: './variant-tags.component.scss'
})
export class VariantTagsComponent {
	private readonly api = inject(CatalogApiService);

	readonly variantId = input.required<ID>();

	protected readonly mayEdit = inject(CatalogContextService).may(PermissionsEnum.PRODUCTS_EDIT);
	protected readonly read = catalogRead<IVariantTag[]>();
	protected readonly change = new CatalogChange();
	/** The tags as picked, saved or not. */
	protected readonly picked = signal<ITag[]>([]);
	protected readonly isChanged = signal(false);

	constructor() {
		effect(() => {
			this.variantId();
			untracked(() => {
				this.read.clear();
				this.change.forget();
				this.load();
			});
		});
		effect(() => {
			const rows = this.read.answer() ?? [];
			untracked(() => this.show(rows));
		});
	}

	protected load(): void {
		this.read.start(this.api.variantTags(this.variantId()));
	}

	protected pick(tags: ITag[]): void {
		this.picked.set([...tags]);
		this.isChanged.set(true);
	}

	protected save(): void {
		const variantId = this.variantId();
		const tagIds = this.picked().map((tag) => tag.id as ID);
		this.change.run(this.api.replaceVariantTags(variantId, tagIds), (rows) => {
			if (this.variantId() === variantId) this.read.answer.set(rows);
		});
	}

	protected discard(): void {
		this.change.forget();
		this.show(this.read.answer() ?? []);
	}

	private show(rows: readonly IVariantTag[]): void {
		this.picked.set(rows.map(({ tag }) => tag).filter((tag): tag is ITag => !!tag));
		this.isChanged.set(false);
	}
}
