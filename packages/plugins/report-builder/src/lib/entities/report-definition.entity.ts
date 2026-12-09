import { Injectable } from '@nestjs/common';
import { ID, ReportDefinitionStatus, ReportDefinitionVisibility } from '@gauzy/contracts';
import {
	MikroOrmBaseEntityRepository,
	MultiORMColumn,
	MultiORMEntity,
	TenantOrganizationBaseEntity
} from '@gauzy/core';

/** The MikroORM repository the entity names. */
@Injectable()
export class MikroOrmReportDefinitionRepository extends MikroOrmBaseEntityRepository<ReportDefinition> {}

/**
 * `report_definition`: a definition a user saved. Its labels, document and last run durations are JSON text (one
 * code path for every dialect and both ORMs). Created by the plugin's migration, registered only with the plugin.
 */
@MultiORMEntity('report_definition', { mikroOrmRepository: () => MikroOrmReportDefinitionRepository })
export class ReportDefinition extends TenantOrganizationBaseEntity {
	@MultiORMColumn({ type: 'varchar', length: 96 })
	key!: string;

	@MultiORMColumn({ type: 'varchar', length: 160 })
	name!: string;

	/** JSON: the name per language. */
	@MultiORMColumn({ type: 'text', nullable: true })
	labels?: string | null;

	@MultiORMColumn({ type: 'text', nullable: true })
	description?: string | null;

	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	categoryKey?: string | null;

	@MultiORMColumn({ type: 'varchar', length: 96 })
	datasetKey!: string;

	/** JSON: the definition document. */
	@MultiORMColumn({ type: 'text' })
	document!: string;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReportDefinitionVisibility.PRIVATE })
	visibility!: ReportDefinitionVisibility;

	@MultiORMColumn({ nullable: true })
	ownerUserId?: ID;

	@MultiORMColumn({ type: 'varchar', length: 96, nullable: true })
	baseKey?: string | null;

	@MultiORMColumn({ type: 'int', nullable: true })
	baseVersion?: number | null;

	@MultiORMColumn({ type: 'boolean', default: false })
	isHeavy!: boolean;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReportDefinitionStatus.ACTIVE })
	status!: ReportDefinitionStatus;

	/** JSON: the durations of the last three runs, in milliseconds. */
	@MultiORMColumn({ type: 'text', nullable: true })
	lastRunMs?: string | null;

	@MultiORMColumn({ type: 'int', default: 1 })
	version!: number;
}
