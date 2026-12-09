import { Injectable } from '@nestjs/common';
import { ID } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportDashboardSettingRepository extends MikroOrmBaseEntityRepository<ReportDashboardSetting> {}

/**
 * `report_dashboard_setting`: what the report builder adds to an existing dashboard. The dashboard itself and its
 * widgets stay in the core tables, as they are.
 */
@MultiORMEntity('report_dashboard_setting', { mikroOrmRepository: () => MikroOrmReportDashboardSettingRepository })
export class ReportDashboardSetting extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	dashboardId!: ID;

	/** JSON: the prompts of the filter bar. */
	@MultiORMColumn({ type: 'text', nullable: true })
	filterBar?: string | null;

	@MultiORMColumn({ type: 'boolean', default: false })
	crossFilter!: boolean;

	@MultiORMColumn({ type: 'int', nullable: true })
	refreshSeconds?: number | null;

	@MultiORMColumn({ type: 'varchar', length: 96, nullable: true })
	templateKey?: string | null;

	@MultiORMColumn({ type: 'int', nullable: true })
	templateVersion?: number | null;

	@MultiORMColumn({ type: 'boolean', default: false })
	wallDisplay!: boolean;
}
