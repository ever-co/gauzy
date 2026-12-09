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
export class MikroOrmReportSnapshotRowRepository extends MikroOrmBaseEntityRepository<ReportSnapshotRow> {}

/**
 * `report_snapshot_row`: one aggregate row of a snapshot, for a period, one combination of dimension values and one
 * scope value, holding additive partials only.
 */
@MultiORMEntity('report_snapshot_row', { mikroOrmRepository: () => MikroOrmReportSnapshotRowRepository })
export class ReportSnapshotRow extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	snapshotId!: ID;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	periodKey!: string;

	@MultiORMColumn({ type: 'varchar', length: 64 })
	dimensionHash!: string;

	/** JSON: the dimension values of the row. */
	@MultiORMColumn({ type: 'text' })
	dimensions!: string;

	/** The dataset's scope value of the rows, or `*` for a dataset without one. */
	@MultiORMColumn({ type: 'varchar', length: 64 })
	scopeKey!: string;

	/** JSON: the partials of each measure. */
	@MultiORMColumn({ type: 'text' })
	measures!: string;
}
