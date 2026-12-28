import { MigrationInterface } from 'typeorm';
import {
	CreateProjectBudgetTables1791000094140,
	CreateProjectCostingSetupTables1791000094100,
	CreateTimeCostingTables1791000094130,
	PROJECT_BUDGET_TABLES,
	PROJECT_COSTING_SETUP_TABLES,
	SeedProjectCostingFeature1791000094190,
	TIME_COSTING_TABLES
} from './migrations';
import { IProjectCostingTable } from './project-costing-tables';

/** The migrations of the plugin, in run order; one that has shipped is never edited or removed. */
export const PROJECT_COSTING_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreateProjectCostingSetupTables1791000094100,
	CreateTimeCostingTables1791000094130,
	CreateProjectBudgetTables1791000094140,
	SeedProjectCostingFeature1791000094190
];

/** Every table the migrations create, in creation order. */
export const PROJECT_COSTING_TABLES: readonly IProjectCostingTable[] = [
	...PROJECT_COSTING_SETUP_TABLES,
	...TIME_COSTING_TABLES,
	...PROJECT_BUDGET_TABLES
];
