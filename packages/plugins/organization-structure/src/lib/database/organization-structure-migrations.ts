import { MigrationInterface } from 'typeorm';
import { SeedOrganizationStructureFeature1791000071190 } from './migrations/1791000071190-SeedOrganizationStructureFeature';
import { SeedOrganizationStructureRolePermissions1791000071195 } from './migrations/1791000071195-SeedOrganizationStructureRolePermissions';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const ORGANIZATION_STRUCTURE_MIGRATIONS: Array<new () => MigrationInterface> = [
	SeedOrganizationStructureFeature1791000071190,
	SeedOrganizationStructureRolePermissions1791000071195
];
