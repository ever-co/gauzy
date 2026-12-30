import { PrimaryKey } from '@mikro-orm/core';
import { PrimaryColumn } from 'typeorm';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, SkipExport } from '@gauzy/core';

/** A short-lived obligation to recheck one approved title. No text, bearer or reusable approval. */
@SkipExport()
@ColumnIndex('IDX_ever_connect_title_watch_due', ['dueAt'])
@MultiORMEntity('ever_connect_title_watch')
export class EverConnectTitleWatch {
	@PrimaryKey({ type: 'varchar', length: 64 })
	@PrimaryColumn({ type: 'varchar', length: 64 })
	id: string;

	@MultiORMColumn({ type: 'varchar', length: 160 })
	tenantId: string;

	@MultiORMColumn({ type: 'varchar', length: 160 })
	organizationId: string;

	@MultiORMColumn({ type: 'varchar', length: 160 })
	memberId: string;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	source: string;

	@MultiORMColumn({ type: 'varchar', length: 64 })
	proof: string;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	state: string;

	@MultiORMColumn({ type: 'bigint' })
	revision: number;

	@MultiORMColumn({ type: 'bigint' })
	observedAt: number;

	@MultiORMColumn({ type: 'bigint' })
	expiresAt: number;

	@MultiORMColumn({ type: 'bigint' })
	dueAt: number;
}
