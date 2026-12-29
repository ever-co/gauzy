/** The lock every migration of this set takes, so an API and a worker starting together run the set once. */
export const SHIFTS_MIGRATION_LOCK = 'gauzy-shifts:migrations';
