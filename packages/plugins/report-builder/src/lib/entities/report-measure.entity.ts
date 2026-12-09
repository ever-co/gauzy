import { Injectable } from '@nestjs/common';
import { ID, ReportMeasureKind } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportMeasureRepository extends MikroOrmBaseEntityRepository<ReportMeasure> {}

/** `report_measure`: a measure or bucketed dimension a tenant adds to a dataset, and its certification. */
@MultiORMEntity('report_measure', { mikroOrmRepository: () => MikroOrmReportMeasureRepository })
export class ReportMeasure extends TenantOrganizationBaseEntity {
	@MultiORMColumn({ type: 'varchar', length: 96 })
	datasetKey!: string;

	@MultiORMColumn({ type: 'varchar', length: 96 })
	key!: string;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReportMeasureKind.MEASURE })
	kind!: ReportMeasureKind;

	/** JSON: the name per language. */
	@MultiORMColumn({ type: 'text', nullable: true })
	labels?: string | null;

	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	/** A formula over the dataset's base measures, or the bucket rules of a dimension (JSON). */
	@MultiORMColumn({ type: 'text' })
	expression!: string;

	@MultiORMColumn({ type: 'varchar', length: 24, nullable: true })
	format?: string | null;

	@MultiORMColumn({ nullable: true })
	ownerUserId?: ID;

	@MultiORMColumn({ type: 'boolean', default: false })
	isCertified!: boolean;

	@MultiORMColumn({ nullable: true })
	certifiedByUserId?: ID;

	@MultiORMColumn({ nullable: true })
	certifiedAt?: Date;
}
