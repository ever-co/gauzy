import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { NbButtonModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { switchMap } from 'rxjs';
import { ID, ITag, PermissionsEnum } from '@gauzy/contracts';
import { TagsColorInputModule } from '@gauzy/ui-core/shared';
import { catalogChange, catalogRead } from '../../common/catalog-request';
import { IVariantTag } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogInactiveDirective } from '../shared/catalog-inactive.directive';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogRefusedComponent } from '../shared/catalog-refused.component';

function tagsOf(rows: readonly IVariantTag[]): ITag[] {
	return rows.map(({ tag }) => tag).filter((tag): tag is ITag => !!tag);
}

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
	protected readonly change = catalogChange();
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

	/** The set is read again before it is written whole, so only the tags put in or taken out here change. */
	protected save(): void {
		const variantId = this.variantId();
		const shown = tagsOf(this.read.answer() ?? []).map(({ id }) => id as ID);
		const picked = this.picked().map(({ id }) => id as ID);
		const request = this.api.variantTags(variantId).pipe(
			switchMap((rows) => {
				const kept = rows
					.map(({ tagId }) => tagId)
					.filter((tagId) => picked.includes(tagId) || !shown.includes(tagId));
				const added = picked.filter((tagId) => !shown.includes(tagId) && !kept.includes(tagId));
				return this.api.replaceVariantTags(variantId, [...kept, ...added]);
			})
		);
		this.change.run(request, (rows) => {
			if (this.variantId() === variantId) this.read.answer.set(rows);
		});
	}

	protected discard(): void {
		this.change.forget();
		this.show(this.read.answer() ?? []);
	}

	private show(rows: readonly IVariantTag[]): void {
		this.picked.set(tagsOf(rows));
		this.isChanged.set(false);
	}
}
