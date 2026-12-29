import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';

/**
 * The feature flag of the purchasing module, off by default. The code belongs to the API's feature catalogue and is
 * not a member of `FeatureEnum`; the web app reads flags by their code, so the cast is all it needs.
 */
export const PURCHASING_FEATURE = 'FEATURE_PURCHASING' as unknown as FeatureEnum;

/** The page section, under `/pages`. */
export const PURCHASING_PATH = 'purchasing';
export const PURCHASING_LINK = `/pages/${PURCHASING_PATH}`;
export const PURCHASE_ORDERS_LINK = `${PURCHASING_LINK}/purchase-orders`;
export const GOODS_RECEIPTS_LINK = `${PURCHASING_LINK}/receipts`;
export const VENDOR_TERMS_LINK = `${PURCHASING_LINK}/vendor-terms`;

/** Where a user without the feature or the permission lands. */
export const PURCHASING_FALLBACK_LINK = '/pages/dashboard';

/** The permissions that open one of the pages each; any of them shows the menu group. */
export const PURCHASING_VIEW_PERMISSIONS = [
	PermissionsEnum.PURCHASE_ORDERS_VIEW,
	PermissionsEnum.GOODS_RECEIPTS_VIEW,
	PermissionsEnum.VENDOR_TERMS_VIEW
];

/** Rows of one list page. The API serves 100 at most. */
export const PURCHASING_PAGE_SIZE = 25;

/** The digits the API keeps after the decimal point of a quantity, a rate and an amount. */
export const PURCHASING_SCALE = 6;
