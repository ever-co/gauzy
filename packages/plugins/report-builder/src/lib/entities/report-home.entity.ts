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
export class MikroOrmReportHomeRepository extends MikroOrmBaseEntityRepository<ReportHome> {}

/**
 * `report_home`: the default dashboard of a role. A user's own default dashboard (`dashboard.isDefault`) wins over
 * it.
 */
@MultiORMEntity('report_home', { mikroOrmRepository: () => MikroOrmReportHomeRepository })
export class ReportHome extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	roleId!: ID;

	@MultiORMColumn()
	dashboardId!: ID;
}
