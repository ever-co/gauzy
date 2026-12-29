import { FeatureEnum } from '@gauzy/contracts';

/**
 * The feature the tax routes are gated by. The tax plugin contributes it at run time, so it is no member of the
 * platform's enum; the store compares codes.
 */
export const FEATURE_TAX = 'FEATURE_TAX' as unknown as FeatureEnum;

/** Where a visitor without the feature, or without the permission, is sent. */
export const TAX_SETTINGS_FALLBACK = '/pages/settings';

/** The core nav section the entries go under. */
export const TAX_SETTINGS_NAV_SECTION_ID = 'settings';

/** The pages, relative to `/pages/settings` (`settings-sections`). */
export const TAX_PATHS = {
	categories: 'taxes/categories',
	rates: 'taxes/rates',
	regimes: 'taxes/regimes',
	testBench: 'taxes/test-bench'
} as const;

/** The most rows one request of a list may ask for. */
export const TAX_PAGE_SIZE = 100;

/** What the API accepts, stated once for the inputs and their checks. */
export const TAX_LIMITS = {
	name: 255,
	code: 64,
	provinceCode: 16,
	postalCodePattern: 64,
	postalCode: 32,
	regimeDescription: 255,
	postingKey: 64,
	label: 255,
	/** Decimals of a rate written as a fraction (`0.081000`), which is four decimals of a percentage. */
	fractionDecimals: 6
} as const;
