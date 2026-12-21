import { PrimaryKey } from '@mikro-orm/core';
import { ApiProperty } from '@nestjs/swagger';
import { PrimaryColumn } from 'typeorm';
import { isMySQL, isPostgres } from '@gauzy/config';
import { MultiORMColumn, MultiORMEntity } from '../core/decorators/entity';
import { MikroOrmTermsNoticeSeenRepository } from './repository/mikro-orm-terms-notice-seen.repository';

/**
 * When a person first saw the in-app notice about one version of a legal document. The period after which that
 * version applies to them runs from this moment.
 *
 * One row per user, document and version, and the three are the primary key: the first row stays, and a repeated
 * report or a second tab has nothing to add to it. Rows are inserted and never updated.
 *
 * Like `TermsAcceptance`, this is evidence and not a `TenantBaseEntity`: the user and the tenant are plain
 * columns without a foreign key, so that deleting an account does not delete the proof that it was told, and so
 * that creating the table takes no lock on the tables they would point at. Its key states both ORMs' own
 * decorators for the reason given there.
 */
@MultiORMEntity('terms_notice_seen', { mikroOrmRepository: () => MikroOrmTermsNoticeSeenRepository })
export class TermsNoticeSeen {
	@ApiProperty({ type: () => String })
	@PrimaryKey({ type: 'string', length: 36 })
	@PrimaryColumn({ type: String, length: 36 })
	userId: string;

	/** Stable document identifier, `<document>:<product>`. */
	@ApiProperty({ type: () => String })
	@PrimaryKey({ type: 'string', length: 255 })
	@PrimaryColumn({ type: String, length: 255 })
	documentId: string;

	@ApiProperty({ type: () => String })
	@PrimaryKey({ type: 'string', length: 64 })
	@PrimaryColumn({ type: String, length: 64 })
	version: string;

	/** The tenant the person was signed in to. A user belongs to one tenant, so it is no part of the key. */
	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: String, length: 36 })
	tenantId: string;

	/** The server's clock, never the browser's. */
	@ApiProperty({ type: () => Date })
	@MultiORMColumn({ type: isPostgres() ? 'timestamptz' : 'datetime', ...(isMySQL() ? { precision: 3 } : {}) })
	firstSeenAt: Date;
}
