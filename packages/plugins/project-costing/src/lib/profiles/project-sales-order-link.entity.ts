import { JoinColumn, RelationId } from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { ID, IProjectSalesOrderLink } from '@gauzy/contracts';
import {
	ColumnIndex,
	DELETED_KEY,
	MigrationKeyColumns,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex,
	OrganizationProject,
	TenantOrganizationBaseEntity
} from '@gauzy/core';
import { MikroOrmProjectSalesOrderLinkRepository } from './repository/mikro-orm-project-sales-order-link.repository';

/**
 * A sales order a project carries out (`project_sales_order_link`); several orders may stand behind one project. The
 * order belongs to another module that need not be installed, so it is named by its id only, without a foreign key.
 */
@MultiORMEntity('project_sales_order_link', { mikroOrmRepository: () => MikroOrmProjectSalesOrderLinkRepository })
@MultiORMPartialUniqueIndex(
	'UQ_project_sales_order_link_project_order',
	['organizationProjectId', 'salesOrderId'],
	'"deletedAt" IS NULL',
	['organizationProjectId', 'salesOrderId', 'deletedKey']
)
@MigrationKeyColumns(DELETED_KEY)
@ColumnIndex('IDX_project_sales_order_link_order', ['salesOrderId'])
export class ProjectSalesOrderLink extends TenantOrganizationBaseEntity implements IProjectSalesOrderLink {
	@ApiProperty({ type: () => String })
	@IsUUID()
	@MultiORMColumn({ type: 'uuid' })
	salesOrderId!: ID;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => OrganizationProject, { nullable: false, onDelete: 'CASCADE' })
	@JoinColumn()
	organizationProject?: OrganizationProject;

	@ApiProperty({ type: () => String })
	@IsUUID()
	@RelationId((it: ProjectSalesOrderLink) => it.organizationProject)
	@MultiORMColumn({ relationId: true })
	organizationProjectId!: ID;
}
