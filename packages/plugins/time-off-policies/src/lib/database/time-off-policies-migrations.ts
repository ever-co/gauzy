import { MigrationInterface } from 'typeorm';
import { CreateTimeOffLedgerAndAccrualTables1791000097100 } from './migrations/1791000097100-CreateTimeOffLedgerAndAccrualTables';
import { SeedTimeOffPoliciesFeature1791000097190 } from './migrations/1791000097190-SeedTimeOffPoliciesFeature';
import { SeedTimeOffPoliciesRolePermissions1791000097195 } from './migrations/1791000097195-SeedTimeOffPoliciesRolePermissions';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const TIME_OFF_POLICIES_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreateTimeOffLedgerAndAccrualTables1791000097100,
	SeedTimeOffPoliciesFeature1791000097190,
	SeedTimeOffPoliciesRolePermissions1791000097195
];
