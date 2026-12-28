import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';

/** Sales → Subscriptions, relative to `/pages/sales` (`sales-sections`); the feature catalogue links to the same page. */
export const SUBSCRIPTIONS_PATH = 'subscriptions';

/** Absolute link of the subscriptions desk, which opens on the list of subscriptions. */
export const SUBSCRIPTIONS_LINK = `/pages/sales/${SUBSCRIPTIONS_PATH}`;

/** Where a page of a switched-off feature leads. */
export const SUBSCRIPTIONS_FALLBACK_LINK = '/pages/dashboard';

/** The core nav section the entry goes under, and the entry's id. */
export const SUBSCRIPTIONS_NAV_SECTION_ID = 'sales';
export const SUBSCRIPTIONS_NAV_ID = 'sales-subscriptions';

/** The other pages of the desk. */
export const PLANS_PATH = 'plans';
export const RUNS_PATH = 'runs';

export const PLANS_LINK = `${SUBSCRIPTIONS_LINK}/${PLANS_PATH}`;

/**
 * The feature code every route of the subscriptions API is gated with, and the one the billing actions of these pages
 * also need. The commerce catalogue contributes both (off by default), so neither is a member of the closed
 * `FeatureEnum`.
 */
export const SUBSCRIPTION_FEATURE = 'FEATURE_SUBSCRIPTION' as unknown as FeatureEnum;
export const SUBSCRIPTION_BILLING_FEATURE = 'FEATURE_SUBSCRIPTION_BILLING' as unknown as FeatureEnum;

/** Opens the desk, as every read of its API. */
export const SUBSCRIPTIONS_VIEW_PERMISSIONS: PermissionsEnum[] = [PermissionsEnum.SUBSCRIPTIONS_VIEW];

/** How many rows a page of a list shows. Their names are asked for in one request, which takes at most twenty. */
export const PAGE_SIZE = 20;

/** The most rows the API answers with at once; the plans of an organization are read in one request. */
export const PLANS_READ = 100;

/** The most subscriptions one billing run can be named, so a preview looks at no more. */
export const RUN_SIZE = 200;

/** How often a billing run under way is asked for its progress. */
export const RUN_POLL_MS = 3_000;

/** The longest texts the API keeps. */
export const REASON_MAX_LENGTH = 255;
export const NOTE_MAX_LENGTH = 255;
export const PLAN_NAME_MAX_LENGTH = 255;
export const PLAN_CODE_MAX_LENGTH = 64;
export const PLAN_DESCRIPTION_MAX_LENGTH = 1_000;
