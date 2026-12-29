import { FeatureEnum } from '@gauzy/contracts';

/**
 * The feature flag of payroll, off by default. The code belongs to the API's feature catalogue and is not a member of
 * `FeatureEnum`; the web app reads flags by their code, so the cast is all it needs.
 */
export const PAYROLL_FEATURE = 'FEATURE_PAYROLL' as unknown as FeatureEnum;

/** The page section, under `/pages`. */
export const PAYROLL_PATH = 'payroll';
export const PAYROLL_LINK = `/pages/${PAYROLL_PATH}`;
export const PAYROLL_RUNS_LINK = `${PAYROLL_LINK}/runs`;

/** Where a user without the feature or the permission lands. */
export const PAYROLL_FALLBACK_LINK = '/pages/dashboard';

/** Rows of one list page. The API serves 100 at most. */
export const PAYROLL_PAGE_SIZE = 25;
