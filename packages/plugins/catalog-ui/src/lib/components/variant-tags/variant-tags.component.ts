import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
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
	private readonly saved = computed(() => tagsOf(this.read.answer() ?? []));
	/** The tags as picked since they were saved; none while nobody picked any. */
	private readonly draft = signal<ITag[] | null>(null);
	/** The tags as picked, saved or not. */
	protected readonly picked = computed(() => this.draft() ?? this.saved());
	protected readonly isChanged = computed(() => !!this.draft());

	constructor() {
		effect(() => {
			this.variantId();
			untracked(() => {
				this.read.clear();
				this.draft.set(null);
				this.change.startOver();
				this.load();
			});
		});
	}

	protected load(): void {
		this.read.start(this.api.variantTags(this.variantId()));
	}

	protected pick(tags: ITag[]): void {
		this.draft.set([...tags]);
	}

	/** The set is read again before it is written whole, so only the tags put in or taken out here change. */
	protected save(): void {
		const variantId = this.variantId();
		const draft = this.draft();
		const read = this.read.answer();
		const shown = this.saved().map(({ id }) => id as ID);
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
			if (this.variantId() !== variantId) return;
			const later = this.draft();
			// What was picked since then was picked on what was sent, or on what was read when the variant was opened again.
			const base = this.read.answer() === read ? picked : this.saved().map(({ id }) => id as ID);
			this.draft.set(later && later !== draft ? this.pickedOn(tagsOf(rows), base, later) : null);
			this.read.put(rows);
		});
	}

	/** The saved tags with what was put in and taken out while they were being saved, which is not saved yet. */
	private pickedOn(saved: ITag[], base: ID[], later: ITag[]): ITag[] {
		const isIn = (tags: ITag[], tag: ITag) => tags.some(({ id }) => id === tag.id);
		const wasThere = ({ id }: ITag) => base.includes(id as ID);
		return [
			...saved.filter((tag) => !wasThere(tag) || isIn(later, tag)),
			...later.filter((tag) => !wasThere(tag) && !isIn(saved, tag))
		];
	}

	protected discard(): void {
		this.change.forget();
		this.draft.set(null);
	}
}
