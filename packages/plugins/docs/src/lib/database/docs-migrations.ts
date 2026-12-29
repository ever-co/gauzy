import { MigrationInterface } from 'typeorm';
import { SeedDriveRolePermissions1791000046195 } from './migrations/1791000046195-SeedDriveRolePermissions';

/**
 * The plugin's own migrations, oldest first; the platform orders them with its own by their timestamps. The tables of
 * the Documents hub are created by the migrations of `@gauzy/core`.
 */
export const DOCS_MIGRATIONS: Array<new () => MigrationInterface> = [SeedDriveRolePermissions1791000046195];
