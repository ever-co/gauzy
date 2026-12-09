import {
	CreateReportDefinitionTables1791000037100,
	REPORT_DEFINITION_TABLES
} from './migrations/1791000037100-CreateReportDefinitionTables';
import {
	CreateReportRunTables1791000037110,
	REPORT_RUN_TABLES
} from './migrations/1791000037110-CreateReportRunTables';
import {
	CreateReportSnapshotTables1791000037120,
	REPORT_SNAPSHOT_TABLES
} from './migrations/1791000037120-CreateReportSnapshotTables';
import {
	CreateReportScheduleTables1791000037130,
	REPORT_SCHEDULE_TABLES
} from './migrations/1791000037130-CreateReportScheduleTables';
import {
	CreateReportDashboardTables1791000037140,
	REPORT_DASHBOARD_TABLES
} from './migrations/1791000037140-CreateReportDashboardTables';
import { SeedReportBuilderFeature1791000037150 } from './migrations/1791000037150-SeedReportBuilderFeature';
import { SeedPlatformReportCatalogue1791000037990 } from './migrations/1791000037990-SeedPlatformReportCatalogue';
import { SeedReportBuilderRolePermissions1791000037995 } from './migrations/1791000037995-SeedReportBuilderRolePermissions';

/** The report builder's migrations, in timestamp order; the platform merges them with every other package's. */
export const REPORT_BUILDER_MIGRATIONS = [
	CreateReportDefinitionTables1791000037100,
	CreateReportRunTables1791000037110,
	CreateReportSnapshotTables1791000037120,
	CreateReportScheduleTables1791000037130,
	CreateReportDashboardTables1791000037140,
	SeedReportBuilderFeature1791000037150,
	SeedPlatformReportCatalogue1791000037990,
	SeedReportBuilderRolePermissions1791000037995
];

/** Every table the report builder's migrations create, in creation order. */
export const REPORT_BUILDER_TABLES = [
	...REPORT_DEFINITION_TABLES,
	...REPORT_RUN_TABLES,
	...REPORT_SNAPSHOT_TABLES,
	...REPORT_SCHEDULE_TABLES,
	...REPORT_DASHBOARD_TABLES
];
