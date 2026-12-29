import { MigrationInterface } from 'typeorm';
import { SeedShiftsFeature1791000096290 } from './migrations';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const SHIFTS_MIGRATIONS: Array<new () => MigrationInterface> = [SeedShiftsFeature1791000096290];
