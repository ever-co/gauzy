import { inject, Injectable } from '@angular/core';
import { EMPTY, Observable } from 'rxjs';
import { Store } from '@gauzy/ui-core/core';
import { SharedRead } from '../common/shared-read';
import { ICatalogChannel, ICatalogItem } from '../models/catalog.model';
import { CatalogApiService } from './catalog-api.service';
import { CatalogContextService } from './catalog-context.service';

const FALLBACK_LANGUAGE = 'en';

/**
 * The two lists nearly every panel works on: the items and the channels of the chosen organization.
 *
 * The API has no search of items by name, and the rows of a collection or of a relation carry an item without its
 * name, so lists and pickers work on one read of all the items. While no single organization is chosen both lists
 * answer nothing; the shell says so instead of a page.
 */
@Injectable({ providedIn: 'root' })
export class CatalogListsService {
	private readonly api = inject(CatalogApiService);
	private readonly context = inject(CatalogContextService);
	private readonly store = inject(Store);
	private readonly itemsRead = new SharedRead<ICatalogItem[]>();
	private readonly channelsRead = new SharedRead<ICatalogChannel[]>();

	/** The language the items are named in. */
	get language(): string {
		return this.store.preferredLanguage || FALLBACK_LANGUAGE;
	}

	items(): Observable<ICatalogItem[]> {
		const scope = this.context.scope();
		if (!scope) return EMPTY;
		const { language } = this;
		return this.itemsRead.get(`${scope.organizationId}:${language}`, () => this.api.items(scope, language));
	}

	channels(): Observable<ICatalogChannel[]> {
		const scope = this.context.scope();
		if (!scope) return EMPTY;
		return this.channelsRead.get(scope.organizationId, () => this.api.channels(scope));
	}

	/** The next panel that asks reads both lists again. */
	forget(): void {
		this.itemsRead.forget();
		this.channelsRead.forget();
	}
}

/** The items whose name or code has the text in it, by name. */
export function findItems(items: readonly ICatalogItem[], text: string): ICatalogItem[] {
	const sought = text.trim().toLowerCase();
	const found = items.filter(({ name, code }) => `${name}\n${code}`.toLowerCase().includes(sought));
	return found.sort((a, b) => a.name.localeCompare(b.name));
}
