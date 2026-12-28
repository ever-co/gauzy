import {
	ChangeDetectionStrategy,
	Component,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	untracked
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { ID } from '@gauzy/contracts';
import { ITEM_PICKER_MATCHES } from '../../catalog-ui.constants';
import { catalogRead } from '../../common/catalog-request';
import { ICatalogItem, ICatalogVariant } from '../../models/catalog.model';
import { CatalogApiService } from '../../services/catalog-api.service';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogListsService, findItems } from '../../services/catalog-lists.service';
import { CatalogNoticeComponent } from './catalog-notice.component';
import { CatalogThumbComponent } from './catalog-thumb.component';
import { variantLabel } from './variant-label';

let pickers = 0;

/** What was picked: an item, with one of its variants when the picker asks for one. */
export interface IPicked {
	item: ICatalogItem;
	variant?: ICatalogVariant;
}

/**
 * Finds an item by its name or code, and one of its variants where a variant is wanted. It lists nothing until
 * something is typed, and stays open after a pick, so several can be added in a row.
 */
@Component({
	selector: 'ngx-item-picker',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [CatalogNoticeComponent, CatalogThumbComponent, FormsModule, NbButtonModule, NbInputModule, TranslatePipe],
	templateUrl: './item-picker.component.html',
	styleUrl: './item-picker.component.scss'
})
export class ItemPickerComponent {
	private readonly api = inject(CatalogApiService);
	private readonly lists = inject(CatalogListsService);
	private readonly context = inject(CatalogContextService);

	readonly labelKey = input.required<string>();
	/** Asks for a variant of the item too. */
	readonly wantsVariant = input(false);
	/** The items, or the variants, that are in the list already: shown, and not offered again. */
	readonly taken = input<readonly ID[]>([]);
	readonly picked = output<IPicked>();

	protected readonly id = `item-picker-${++pickers}`;
	protected readonly read = catalogRead<ICatalogItem[]>();
	protected readonly variants = catalogRead<ICatalogVariant[]>();
	protected readonly text = signal('');
	/** The item whose variants are offered. */
	protected readonly opened = signal<ICatalogItem | null>(null);

	private readonly found = computed(() =>
		this.text().trim() ? findItems(this.read.answer() ?? [], this.text()) : []
	);
	protected readonly matches = computed(() => this.found().slice(0, ITEM_PICKER_MATCHES));
	protected readonly more = computed(() => this.found().length - this.matches().length);
	protected readonly nothingFound = computed(
		() => !!this.text().trim() && !!this.read.answer() && !this.found().length
	);

	constructor() {
		// Another organization has other items.
		effect(() => {
			this.context.scope();
			untracked(() => {
				this.read.clear();
				this.load();
			});
		});
	}

	protected load(): void {
		this.read.start(this.lists.items());
	}

	protected search(text: string): void {
		this.text.set(text);
		this.close();
	}

	protected isTaken(id: ID): boolean {
		return this.taken().includes(id);
	}

	protected choose(item: ICatalogItem): void {
		if (this.wantsVariant()) {
			this.opened.set(item);
			this.variants.clear();
			this.variants.start(this.api.variants(item.id));
		} else if (!this.isTaken(item.id)) {
			this.picked.emit({ item });
		}
	}

	protected chooseVariant(item: ICatalogItem, variant: ICatalogVariant): void {
		if (!this.isTaken(variant.id)) this.picked.emit({ item, variant });
	}

	/** Back from the variants of an item to the items found. */
	protected close(): void {
		this.opened.set(null);
		this.variants.clear();
	}

	protected labelOf(variant: ICatalogVariant, index: number): string {
		return variantLabel(variant) || `#${index + 1}`;
	}
}
