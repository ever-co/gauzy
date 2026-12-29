import { FeatureEnum } from '@gauzy/contracts';

/** The catalog's section of the app (`/pages/catalog`), a page section of its own. */
export const CATALOG_PATH = 'catalog';
export const CATALOG_LINK = `/pages/${CATALOG_PATH}`;

/** The pages under it. */
export const CATALOG_ITEMS_PATH = 'items';
export const CATALOG_COLLECTIONS_PATH = 'collections';
export const CATALOG_UNITS_PATH = 'units';

/** The link the feature list gives for the product catalog: the products are managed on the inventory page. */
export const CATALOG_PRODUCTS_PATH = 'products';
export const INVENTORY_LINK = '/pages/organization/inventory';

/** The core nav section the entry goes under, the entry it stands before (right after Inventory), and its id. */
export const CATALOG_NAV_SECTION_ID = 'organization';
export const CATALOG_NAV_BEFORE_ID = 'organization-tags';
export const CATALOG_NAV_ID = 'organization-catalog';

/**
 * The features the catalog's pages need, both of them. The API's catalog plugin contributes them to the feature
 * catalog, so neither is a member of the closed `FeatureEnum`.
 */
export const CATALOG_FEATURE = 'FEATURE_CATALOG' as unknown as FeatureEnum;
export const ITEM_MASTER_FEATURE = 'FEATURE_ITEM_MASTER' as unknown as FeatureEnum;

/** How many items a list shows before "Show more". */
export const CATALOG_LIST_STEP = 50;

/** How many matches the item picker shows; more of them are found by typing. */
export const ITEM_PICKER_MATCHES = 8;

/** The most rows the channel route answers in one page. */
export const CHANNEL_PAGE_SIZE = 100;

/** Where the images of variants are stored. */
export const VARIANT_IMAGE_FOLDER = 'product_variants';
