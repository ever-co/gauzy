import { MigrationInterface } from 'typeorm';
import { CreateHrRecordTables1791000095100 } from './migrations/1791000095100-CreateHrRecordTables';
import { SeedHrLifecycleFeature1791000095190 } from './migrations/1791000095190-SeedHrLifecycleFeature';
import { SeedHrLifecycleRolePermissions1791000095195 } from './migrations/1791000095195-SeedHrLifecycleRolePermissions';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const HR_LIFECYCLE_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreateHrRecordTables1791000095100,
	SeedHrLifecycleFeature1791000095190,
	SeedHrLifecycleRolePermissions1791000095195
];
