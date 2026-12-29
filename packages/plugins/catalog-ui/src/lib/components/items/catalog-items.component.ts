import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NbButtonModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { CATALOG_ITEMS_PATH, CATALOG_LINK, CATALOG_LIST_STEP } from '../../catalog-ui.constants';
import { catalogRead } from '../../common/catalog-request';
import { ICatalogItem } from '../../models/catalog.model';
import { CatalogContextService } from '../../services/catalog-context.service';
import { CatalogListsService, findItems } from '../../services/catalog-lists.service';
import { CatalogNoticeComponent } from '../shared/catalog-notice.component';
import { CatalogThumbComponent } from '../shared/catalog-thumb.component';
import { NOT_SOLD_KEYS } from './not-sold';

/**
 * The items of the organization, to open the one whose channels, related items or variants are to be changed. Items
 * are made and priced on the inventory page; this list leads to what the catalog adds to them.
 */
@Component({
	selector: 'ngx-catalog-items',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		CatalogNoticeComponent,
		CatalogThumbComponent,
		FormsModule,
		NbButtonModule,
		NbInputModule,
		RouterLink,
		TranslatePipe
	],
	templateUrl: './catalog-items.component.html',
	styleUrl: './catalog-items.component.scss'
})
export class CatalogItemsComponent {
	private readonly lists = inject(CatalogListsService);
	private readonly context = inject(CatalogContextService);

	protected readonly itemsLink = `${CATALOG_LINK}/${CATALOG_ITEMS_PATH}`;
	protected readonly notSoldKeys = NOT_SOLD_KEYS;
	protected readonly read = catalogRead<ICatalogItem[]>();
	protected readonly text = signal('');
	private readonly limit = signal(CATALOG_LIST_STEP);

	protected readonly found = computed(() => findItems(this.read.answer() ?? [], this.text()));
	protected readonly shown = computed(() => this.found().slice(0, this.limit()));
	protected readonly hasMore = computed(() => this.shown().length < this.found().length);

	constructor() {
		effect(() => {
			this.context.scope();
			untracked(() => {
				this.read.clear();
				this.search('');
				this.load();
			});
		});
	}

	protected load(): void {
		this.read.start(this.lists.items());
	}

	protected refresh(): void {
		this.lists.forget();
		this.load();
	}

	protected search(text: string): void {
		this.text.set(text);
		this.limit.set(CATALOG_LIST_STEP);
	}

	protected showMore(): void {
		this.limit.update((limit) => limit + CATALOG_LIST_STEP);
	}
}
