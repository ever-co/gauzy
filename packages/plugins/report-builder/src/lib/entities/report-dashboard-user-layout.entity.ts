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
export class MikroOrmReportDashboardUserLayoutRepository extends MikroOrmBaseEntityRepository<ReportDashboardUserLayout> {}

/**
 * `report_dashboard_user_layout`: a reader's own arrangement of a shared dashboard. A table, because the user's
 * interface preferences hold 16 KB at most.
 */
@MultiORMEntity('report_dashboard_user_layout', {
	mikroOrmRepository: () => MikroOrmReportDashboardUserLayoutRepository
})
export class ReportDashboardUserLayout extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	dashboardId!: ID;

	@MultiORMColumn()
	userId!: ID;

	/** JSON: the ids of the widgets the reader hid. */
	@MultiORMColumn({ type: 'text', nullable: true })
	hiddenWidgetIds?: string | null;

	/** JSON: the reader's position of each widget. */
	@MultiORMColumn({ type: 'text', nullable: true })
	positions?: string | null;
}
