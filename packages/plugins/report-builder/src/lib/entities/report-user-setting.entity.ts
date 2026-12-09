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
export class MikroOrmReportUserSettingRepository extends MikroOrmBaseEntityRepository<ReportUserSetting> {}

/**
 * `report_user_setting`: a user's last prompts and layout of one definition, on every device. A table, because the
 * user's interface preferences hold 16 KB at most, too little for settings per definition.
 */
@MultiORMEntity('report_user_setting', { mikroOrmRepository: () => MikroOrmReportUserSettingRepository })
export class ReportUserSetting extends TenantOrganizationBaseEntity {
	@MultiORMColumn()
	userId!: ID;

	@MultiORMColumn({ type: 'varchar', length: 96 })
	definitionKey!: string;

	/** JSON: the prompt values. */
	@MultiORMColumn({ type: 'text', nullable: true })
	prompts?: string | null;

	/** JSON: the viewer layout. */
	@MultiORMColumn({ type: 'text', nullable: true })
	layout?: string | null;
}
