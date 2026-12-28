/** The routes live under `/api/reminders`. */
export const REMINDER_ROUTE_PREFIX = '/reminders';

/** The package's name, which owns the category below. */
export const REMINDER_PACKAGE = '@gauzy/plugin-task-automations';

/** The category of a person's own reminder, and of one whose own category no loaded package declares. */
export const REMINDER_CATEGORY = 'reminder';

/** A time in text states its zone, `Z` or an offset such as `+02:00`: one without would be read in the server's. */
export const TIME_WITH_ZONE = /^[\d-]{10}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})$/i;

/** What the notice of a reminder about no record names as its record: the reminder itself. */
export const REMINDER_RECORD_TYPE = 'Reminder';

/** The every-minute sweep: the queue the worker's schedule asks for it on, and the name of the schedule and its job. */
export const REMINDERS_QUEUE_NAME = 'automation-reminders';
export const REMINDERS_JOB = 'automations.reminders';

/** Without a queue the API sweeps on its own timer, this often. */
export const REMINDERS_INTERVAL_MS = 60_000;

/** How many due reminders a sweep reads at a time, and the most batches it goes on for; the next minute takes the rest. */
export const REMINDERS_BATCH = 100;
export const REMINDERS_MAX_BATCHES = 50;

/**
 * How long a sweep that took a reminder up may take to send it. After that it is taken up again: by then the sweep
 * stopped in between, or its notice was not filed.
 */
export const REMINDER_CLAIM_MS = 5 * 60_000;

/** The most of a note a notice carries: the in-app entry's text column holds 255 characters on MySQL. */
export const REMINDER_NOTICE_BODY_LENGTH = 255;
