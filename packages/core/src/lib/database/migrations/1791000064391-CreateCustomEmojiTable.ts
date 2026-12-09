import { MigrationInterface, QueryRunner } from 'typeorm';
import { dropTableIfExists, lockMigrations } from '../migration-helpers';
import { baseEntityForeignKeys, baseEntityIndexes, createCoreTableIfMissing, ICoreTableSpec } from '../core-table';

/** Serialises concurrent runs of this migration on PostgreSQL. */
const LOCK_KEY = 'gauzy-core:custom-emoji-table';

const CUSTOM_EMOJI: ICoreTableSpec = {
	name: 'custom_emoji',
	primaryKey: 'PK_03b878a35504f25c918bb510589',
	columns: {
		postgres: [`"shortcode" character varying(64) NOT NULL`, `"fileId" uuid`].join(', '),
		sqlite: [`"shortcode" varchar(64) NOT NULL`, `"fileId" varchar`].join(', '),
		mysql: ['`shortcode` varchar(64) NOT NULL', '`fileId` varchar(36) NULL'].join(', ')
	},
	indexes: [
		...baseEntityIndexes({
			createdByUserId: 'IDX_fcc508de71db1dba9fc1a5f697',
			updatedByUserId: 'IDX_4fe28a8fb51099a5d057fda70c',
			deletedByUserId: 'IDX_c4b236aa41b4c88f30617464b0',
			isActive: 'IDX_90c9eb92f824e1805188034b15',
			isArchived: 'IDX_43f2658aaabb1dc610e6673367',
			tenantId: 'IDX_6bd967f75ea01b9c4e5eee9288',
			organizationId: 'IDX_b0a627e8c2899006c9d4fcab6c'
		}),
		{ name: 'IDX_b46ccee0d0ecf743106c8de268', columns: ['fileId'] },
		// A shortcode names one picture of the organization for good, archived emoji included.
		{ name: 'IDX_custom_emoji_shortcode', columns: ['tenantId', 'organizationId', 'shortcode'], unique: true }
	],
	foreignKeys: [
		...baseEntityForeignKeys({
			createdByUserId: 'FK_fcc508de71db1dba9fc1a5f697c',
			updatedByUserId: 'FK_4fe28a8fb51099a5d057fda70c0',
			deletedByUserId: 'FK_c4b236aa41b4c88f30617464b0d',
			tenantId: 'FK_6bd967f75ea01b9c4e5eee92886',
			organizationId: 'FK_b0a627e8c2899006c9d4fcab6c8'
		}),
		{ name: 'FK_b46ccee0d0ecf743106c8de268a', column: 'fileId', references: 'image_asset', onDelete: 'SET NULL' }
	]
};

/**
 * Creates `custom_emoji`: the pictures an organization adds to its emoji, one shortcode each.
 *
 * Purely additive: one new, empty table; no existing table, column or row is touched, reactions included (a reaction
 * keeps naming an emoji by its text). Every statement is guarded (`IF NOT EXISTS`, or a probe of the catalogue for the
 * indexes and foreign keys), so running `up` again issues no DDL, and an advisory lock serialises two processes booting
 * together on PostgreSQL. `down` drops the table.
 */
export class CreateCustomEmojiTable1791000064391 implements MigrationInterface {
	name = 'CreateCustomEmojiTable1791000064391';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		await createCoreTableIfMissing(queryRunner, CUSTOM_EMOJI);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await lockMigrations(queryRunner, LOCK_KEY);
		await dropTableIfExists(queryRunner, CUSTOM_EMOJI.name);
	}
}
