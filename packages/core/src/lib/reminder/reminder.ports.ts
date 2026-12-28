/**
 * The platform's reminders, for any feature that reminds people at a time.
 *
 * A feature injects the token as optional and calls `IReminderScheduler` (`@gauzy/contracts`): it names no other
 * package. The installation binds both tokens to the one reminder table in its composition module
 * (`apps/api/src/plugin-composition.ts`), whatever features are switched on; where nothing is bound, a feature keeps
 * the reminders it sends itself.
 */
export const REMINDERS = Symbol('REMINDERS');

/** The same reminders under the name approval workflows ask for them by: a task's reminder points, until it is decided. */
export const WORKFLOW_REMINDERS = Symbol('WORKFLOW_REMINDERS');
