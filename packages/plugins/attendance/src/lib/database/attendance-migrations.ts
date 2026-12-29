import { MigrationInterface } from 'typeorm';
import { SeedAttendanceFeatures1791000096190 } from './migrations';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const ATTENDANCE_MIGRATIONS: Array<new () => MigrationInterface> = [SeedAttendanceFeatures1791000096190];
