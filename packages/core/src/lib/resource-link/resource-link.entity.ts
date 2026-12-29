import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from '@mikro-orm/core';
import { JoinColumn, RelationId } from 'typeorm';
import { IsNotEmpty, IsOptional, IsString, IsUrl, IsUUID } from 'class-validator';
import { ID, IEmployee, IResourceLink, IURLMetaData, RecordLinkedByEnum } from '@gauzy/contracts';
import { isBetterSqlite3, isMySQL, isSqlite } from '@gauzy/config';
import { BasePerEntityType, Employee } from '../core/entities/internal';
import {
	ColumnIndex,
	MultiORMColumn,
	MultiORMEntity,
	MultiORMManyToOne,
	MultiORMPartialUniqueIndex
} from '../core/decorators/entity';
import { MikroOrmResourceLinkRepository } from './repository/mikro-orm-resource-link.repository';

/** The longest record type key (as the record type registry takes them) and role a link to a record can hold. */
export const RECORD_LINK_TYPE_MAX_LENGTH = 64;
export const RECORD_LINK_ROLE_MAX_LENGTH = 32;

/**
 * The linked record's id, as `AddResourceLinkRecordTarget1791000201500` creates it. MySQL gets the 36 characters
 * stated: schema synchronization would give a `uuid` 255 there, and the unique key would be longer than InnoDB allows.
 */
function targetIdColumn() {
	return isMySQL()
		? ({ type: 'varchar', length: 36, nullable: true } as const)
		: ({ type: 'uuid', nullable: true } as const);
}

/** The two ends of a link between two records, in the order of its unique key. */
const RECORD_LINK_KEY = ['entity', 'entityId', 'targetEntity', 'targetEntityId'];

/**
 * A link one record carries: to a URL, or to another record.
 *
 * A row has a `url` or a record target (`targetEntity` and `targetEntityId`), never both. The resource link routes read
 * and write the rows with a `url` only; `ResourceLinkService.link`, `unlink` and `linksOf` are the way to the others.
 *
 * Two records are linked once: `AddResourceLinkRecordTarget1791000201500` builds the unique key on the rows with a
 * target. MySQL has no filtered index and needs none here: rows without a target hold NULL in the key and never compete.
 */
@MultiORMEntity('resource_link', { mikroOrmRepository: () => MikroOrmResourceLinkRepository })
@MultiORMPartialUniqueIndex(
	'UQ_resource_link_record_target',
	RECORD_LINK_KEY,
	'"targetEntityId" IS NOT NULL',
	RECORD_LINK_KEY
)
@ColumnIndex('IDX_resource_link_tenant_target', ['tenantId', 'targetEntity', 'targetEntityId'])
export class ResourceLink extends BasePerEntityType implements IResourceLink {
	[EntityRepositoryType]?: MikroOrmResourceLinkRepository;

	/**
	 * The title of the resource link.
	 * This property holds a brief and descriptive title representing the resource.
	 * Empty on a link to a record: that record has its own title, which not every reader of the link may see.
	 */
	@ApiProperty({ type: String })
	@IsNotEmpty()
	@IsString()
	@MultiORMColumn()
	title: string;

	/**
	 * The URL of the resource.
	 * This property stores the link to the resource associated with the entry.
	 * Empty on a link to a record only: the routes still ask for a URL.
	 */
	@ApiProperty({ type: String })
	@IsNotEmpty()
	@IsUrl()
	@MultiORMColumn({ type: 'text', nullable: true })
	url: string;

	/**
	 * Metadata associated with the resource.
	 * This property stores additional data that can vary in type depending on the database.
	 * For SQLite, it's stored as a text string, otherwise as a JSON object.
	 */
	@ApiPropertyOptional({ type: () => (isSqlite() || isBetterSqlite3() ? String : Object) })
	@IsOptional()
	@MultiORMColumn({ nullable: true, type: isSqlite() || isBetterSqlite3() ? 'text' : 'json' })
	metaData?: string | IURLMetaData;

	/*
	|--------------------------------------------------------------------------
	| The record a link points to. Neither documented nor validated: the routes drop these fields from every body and
	| never answer a row that has them.
	|--------------------------------------------------------------------------
	*/

	/** The record type of the linked record: a `BaseEntityEnum` value or a registered record type key. */
	@MultiORMColumn({ type: 'varchar', length: RECORD_LINK_TYPE_MAX_LENGTH, nullable: true })
	targetEntity?: string | null;

	/** The linked record. */
	@MultiORMColumn(targetIdColumn())
	targetEntityId?: ID | null;

	/** How the two records are linked: `PRIMARY`, `RELATED` or a feature's own role. */
	@MultiORMColumn({ type: 'varchar', length: RECORD_LINK_ROLE_MAX_LENGTH, nullable: true })
	role?: string | null;

	/** Who made the link. */
	@MultiORMColumn({ type: 'varchar', length: 16, nullable: true })
	linkedBy?: RecordLinkedByEnum | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/
	/**
	 * Resource Link Author (Employee).
	 */
	@MultiORMManyToOne(() => Employee, {
		/** Indicates if relation column value can be nullable or not. */
		nullable: true,

		/** Database cascade action on delete. */
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	employee?: IEmployee;

	/**
	 * Resource Link Author ID.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	@RelationId((it: ResourceLink) => it.employee)
	@ColumnIndex()
	@MultiORMColumn({ nullable: true, relationId: true })
	employeeId?: ID;
}
