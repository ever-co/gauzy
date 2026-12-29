import { MigrationInterface } from 'typeorm';
import { SeedPayrollFeature1791000098190 } from './migrations/1791000098190-SeedPayrollFeature';
import { SeedPayrollRolePermissions1791000098195 } from './migrations/1791000098195-SeedPayrollRolePermissions';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const PAYROLL_MIGRATIONS: Array<new () => MigrationInterface> = [
	SeedPayrollFeature1791000098190,
	SeedPayrollRolePermissions1791000098195
];
