import { FeatureEnum, PermissionsEnum } from '@gauzy/contracts';

/** Settings → Administration, relative to `/pages/settings` (`settings-sections`). */
export const ADMIN_CONSOLE_PATH = 'administration';

/** Absolute link of the console home. */
export const ADMIN_CONSOLE_LINK = `/pages/settings/${ADMIN_CONSOLE_PATH}`;

/** The core nav section the entry goes under, and the entry's id. */
export const ADMIN_CONSOLE_NAV_SECTION_ID = 'settings';
export const ADMIN_CONSOLE_NAV_ID = 'settings-administration';

/** The pages under the console home. */
export const ADMIN_JOBS_PATH = 'jobs';
export const ADMIN_WORKERS_PATH = 'workers';
export const ADMIN_QUEUES_PATH = 'queues';
export const ADMIN_DEAD_LETTERS_PATH = 'dead-letters';

/**
 * The feature code every console route of the API is gated with. The API's administration console plugin contributes
 * it to the feature catalogue, so it is not a member of the closed `FeatureEnum`.
 */
export const ADMIN_CONSOLE_FEATURE = 'FEATURE_ADMIN_CONSOLE' as unknown as FeatureEnum;

/** The permissions the console's pages ask for, contributed by the same API plugin and not part of the enumeration. */
export const AdminConsolePermission = {
	/** Open the console home. */
	VIEW: 'ADMIN_CONSOLE_VIEW' as unknown as PermissionsEnum,
	/** Read the jobs, their runs, the workers and the queues; the API also asks for the installation's operator. */
	JOBS_VIEW: 'ADMIN_JOBS_VIEW' as unknown as PermissionsEnum,
	/** Pause, resume, reschedule and run jobs, and read, replay and discard failed jobs; operator only too. */
	JOBS_MANAGE: 'ADMIN_JOBS_MANAGE' as unknown as PermissionsEnum
} as const;

/** Any of them opens the console: the home shows each person the areas their own permissions open. */
export const ADMIN_CONSOLE_PERMISSIONS: PermissionsEnum[] = [
	AdminConsolePermission.VIEW,
	AdminConsolePermission.JOBS_VIEW,
	AdminConsolePermission.JOBS_MANAGE
];

/** How many rows a page of runs or of failed jobs shows. */
export const ADMIN_PAGE_SIZE = 50;

/** The most consumers, and the most subscriptions, the API lists of what waits outside the queues. */
export const ADMIN_BACKLOG_ROWS = 50;

/** The most runs the API answers in one read; the run chart is drawn from one read. */
export const ADMIN_RUN_CHART_READ = 500;

/** The days the run chart covers, the same window as the job summary's counts. */
export const ADMIN_RUN_CHART_DAYS = 14;

/** The longest reason a control change keeps, and the longest a discard keeps (the API's own limits). */
export const JOB_CONTROL_REASON_MAX_LENGTH = 1_000;
export const DEAD_LETTER_REASON_MAX_LENGTH = 255;
