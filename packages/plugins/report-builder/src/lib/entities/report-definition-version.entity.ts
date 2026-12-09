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
export class MikroOrmReportDefinitionVersionRepository extends MikroOrmBaseEntityRepository<ReportDefinitionVersion> {}

/** `report_definition_version`: a saved state of a definition; deleting the definition deletes its versions. */
@MultiORMEntity('report_definition_version', { mikroOrmRepository: () => MikroOrmReportDefinitionVersionRepository })
export class ReportDefinitionVersion extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	definitionId!: ID;

	@MultiORMColumn({ type: 'int' })
	version!: number;

	/** JSON: the definition document as it was saved. */
	@MultiORMColumn({ type: 'text' })
	document!: string;

	@MultiORMColumn({ nullable: true })
	changedByUserId?: ID;
}
