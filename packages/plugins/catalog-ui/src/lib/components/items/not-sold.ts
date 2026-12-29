import { ItemNotSold } from '../../models/catalog.model';

/** What a list says about an item that is sold nowhere, whatever its channels say. */
export const NOT_SOLD_KEYS: Readonly<Record<ItemNotSold, string>> = {
	DISABLED: 'CATALOG.ITEMS.DISABLED',
	DRAFT: 'CATALOG.STATUS.DRAFT',
	ARCHIVED: 'CATALOG.STATUS.ARCHIVED'
};

/** The same on the item's own page, where its channels stand under it. */
export const NOT_SOLD_HINT_KEYS: Readonly<Record<ItemNotSold, string>> = {
	DISABLED: 'CATALOG.ITEM.NOT_SOLD.DISABLED',
	DRAFT: 'CATALOG.ITEM.NOT_SOLD.DRAFT',
	ARCHIVED: 'CATALOG.ITEM.NOT_SOLD.ARCHIVED'
};
