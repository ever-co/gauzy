import { ReportDefinition } from './report-definition.entity';
import { ReportDefinitionVersion } from './report-definition-version.entity';
import { ReportMeasure } from './report-measure.entity';
import { ReportUserSetting } from './report-user-setting.entity';
import { ReportRun } from './report-run.entity';
import { ReportSnapshot } from './report-snapshot.entity';
import { ReportSnapshotRow } from './report-snapshot-row.entity';
import { ReportSchedule } from './report-schedule.entity';
import { ReportScheduleRun } from './report-schedule-run.entity';
import { ReportDelivery } from './report-delivery.entity';
import { ReportDashboardSetting } from './report-dashboard-setting.entity';
import { ReportDashboardUserLayout } from './report-dashboard-user-layout.entity';
import { ReportHome } from './report-home.entity';

export * from './report-definition.entity';
export * from './report-definition-version.entity';
export * from './report-measure.entity';
export * from './report-user-setting.entity';
export * from './report-run.entity';
export * from './report-snapshot.entity';
export * from './report-snapshot-row.entity';
export * from './report-schedule.entity';
export * from './report-schedule-run.entity';
export * from './report-delivery.entity';
export * from './report-dashboard-setting.entity';
export * from './report-dashboard-user-layout.entity';
export * from './report-home.entity';

/** Every entity the plugin registers with both ORMs; their tables are created by the plugin's migrations. */
export const REPORT_BUILDER_ENTITIES = [
	ReportDefinition,
	ReportDefinitionVersion,
	ReportMeasure,
	ReportUserSetting,
	ReportRun,
	ReportSnapshot,
	ReportSnapshotRow,
	ReportSchedule,
	ReportScheduleRun,
	ReportDelivery,
	ReportDashboardSetting,
	ReportDashboardUserLayout,
	ReportHome
];
