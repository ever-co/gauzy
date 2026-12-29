import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';

/** Sales → Returns, relative to `/pages/sales` (`sales-sections`); the feature catalogue links to the same page. */
export const RETURNS_PATH = 'returns';

/** Absolute link of the returns desk, which opens on the list of returns. */
export const RETURNS_LINK = `/pages/sales/${RETURNS_PATH}`;

/** The core nav section the entry goes under, and the entry's id. */
export const RETURNS_NAV_SECTION_ID = 'sales';
export const RETURNS_NAV_ID = 'sales-returns';

/** The other pages of the desk. */
export const CLAIMS_PATH = 'claims';
export const EXCHANGES_PATH = 'exchanges';
export const RETURN_REASONS_PATH = 'reasons';

export const CLAIMS_LINK = `${RETURNS_LINK}/${CLAIMS_PATH}`;
export const EXCHANGES_LINK = `${RETURNS_LINK}/${EXCHANGES_PATH}`;

/**
 * The feature code every route of the returns API is gated with. The commerce catalogue contributes it (off by
 * default), so it is not a member of the closed `FeatureEnum`.
 */
export const RETURNS_FEATURE = 'FEATURE_RETURNS' as unknown as FeatureEnum;

/** Any of them opens the desk: it shows each person the pages their own permissions open. */
export const RETURNS_VIEW_PERMISSIONS: PermissionsEnum[] = [
	PermissionsEnum.RETURNS_VIEW,
	PermissionsEnum.CLAIMS_VIEW,
	PermissionsEnum.EXCHANGES_VIEW
];

/** How many rows a page of a list shows. Their orders are asked for in one request, which takes at most twenty. */
export const RETURNS_PAGE_SIZE = 20;

/** The reasons of an organization are a short list; they are read in one request. */
export const RETURN_REASONS_READ = 500;

/** The longest texts the API keeps. */
export const REASON_MAX_LENGTH = 255;
export const NOTE_MAX_LENGTH = 1_000;
export const REASON_CODE_MAX_LENGTH = 64;
export const REASON_LABEL_MAX_LENGTH = 255;
