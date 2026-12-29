import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationColumnType,
	MigrationDialect,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	addColumnIfMissing,
	addForeignKeyIfMissing,
	createIndexIfMissing,
	hasColumn,
	hasConstraint,
	hasIndex,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor
} from '../migration-helpers';

/** One column this migration adds to an existing table. */
interface IAddedColumn {
	readonly name: string;
	readonly type: MigrationColumnType;
}

/** An index of an existing table. `notNull` names the column a unique key holds for only where it has a value. */
interface IAddedIndex {
	readonly name: string;
	readonly columns: readonly string[];
	readonly notNull?: string;
}

const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36) NULL', sqlite: 'varchar' };
const TIMESTAMP: MigrationColumnType = { postgres: 'TIMESTAMP', mysql: 'datetime NULL', sqlite: 'datetime' };
const DATE: MigrationColumnType = { postgres: 'date', mysql: 'date NULL', sqlite: 'date' };
const INTEGER: MigrationColumnType = { postgres: 'integer', mysql: 'int NULL', sqlite: 'integer' };
const TEXT: MigrationColumnType = { postgres: 'text', mysql: 'text NULL', sqlite: 'text' };
const FLAG: MigrationColumnType = { postgres: 'boolean', mysql: 'tinyint NULL', sqlite: 'boolean' };
const FALSE_FLAG: MigrationColumnType = {
	postgres: 'boolean NOT NULL DEFAULT false',
	mysql: 'tinyint NOT NULL DEFAULT 0',
	sqlite: 'boolean NOT NULL DEFAULT (0)'
};

function numeric(precision: number, scale: number): MigrationColumnType {
	return {
		postgres: `numeric(${precision},${scale})`,
		mysql: `decimal(${precision},${scale}) NULL`,
		sqlite: `numeric(${precision},${scale})`
	};
}

function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length}) NULL`,
		sqlite: `varchar(${length})`
	};
}

/** A short code every existing row gets a value of, in the same statement that adds the column. */
function code(defaultValue: string): MigrationColumnType {
	return {
		postgres: `character varying(8) NOT NULL DEFAULT '${defaultValue}'`,
		mysql: `varchar(8) NOT NULL DEFAULT '${defaultValue}'`,
		sqlite: `varchar(8) NOT NULL DEFAULT ('${defaultValue}')`
	};
}

function column(name: string, type: MigrationColumnType): IAddedColumn {
	return { name, type };
}

/**
 * The columns each table gains. Every one is nullable or defaulted to what today's rows mean. References to users,
 * pipelines, stages, territories, campaigns, quotations and list items carry no foreign key: several of those tables
 * belong to plugins, and a removed owner or stage must not remove or block a contact or a deal.
 */
const ADDED_COLUMNS: Readonly<Record<string, readonly IAddedColumn[]>> = {
	organization_contact: [
		column('ownerUserId', UUID),
		column('leadStageId', UUID),
		column('qualifiedByUserId', UUID),
		column('convertedByUserId', UUID),
		column('convertedDealId', UUID),
		column('territoryId', UUID),
		column('campaignId', UUID),
		column('jobTitle', varchar(255)),
		column('companyName', varchar(255)),
		column('leadScore', INTEGER),
		column('leadTemperature', varchar(8)),
		column('qualification', varchar(16)),
		column('qualifiedAt', TIMESTAMP),
		column('convertedAt', TIMESTAMP),
		column('employeeBand', varchar(16)),
		column('annualRevenue', numeric(20, 6)),
		column('annualRevenueCurrency', varchar(3)),
		column('socialLinks', TEXT),
		column('languageCode', varchar(10)),
		column('intake', TEXT),
		column('reference', varchar(64)),
		column('phoneKey', varchar(32)),
		column('websiteDomain', varchar(255)),
		column('nameKey', varchar(255))
	],
	contact: [column('middleName', varchar(100)), column('salutationId', UUID)],
	deal: [
		column('ownerUserId', UUID),
		column('dealTypeId', UUID),
		column('sourceId', UUID),
		column('campaignId', UUID),
		column('territoryId', UUID),
		column('sourceLeadId', UUID),
		column('pipelineId', UUID),
		column('lostAtStageId', UUID),
		column('wonQuotationId', UUID),
		column('amount', numeric(20, 6)),
		column('currency', varchar(3)),
		column('probabilityPercent', numeric(5, 2)),
		column('probabilitySetInStageId', UUID),
		column('expectedCloseDate', DATE),
		column('nextStepDueAt', DATE),
		column('closedAt', TIMESTAMP),
		column('stageEnteredAt', TIMESTAMP),
		column('lastActivityAt', TIMESTAMP),
		column('outcome', code('OPEN')),
		column('amountFromLines', FLAG),
		column('nextStep', varchar(255)),
		column('description', TEXT),
		column('lostNote', TEXT),
		column('reference', varchar(64)),
		column('externalId', varchar(255))
	],
	pipeline: [column('kind', code('DEAL')), column('isDefault', FALSE_FLAG)],
	pipeline_stage: [
		column('kind', code('OPEN')),
		column('color', varchar(16)),
		column('probability', numeric(5, 2)),
		column('staleAfterDays', INTEGER),
		column('requiredFields', TEXT)
	],
	contact_buyer: [
		column('jobTitle', varchar(255)),
		column('department', varchar(255)),
		// SQLite takes a foreign key of an existing table only with the column that carries it.
		column('reportsToBuyerId', {
			...UUID,
			sqlite: 'varchar REFERENCES "contact_buyer" ("id") ON DELETE SET NULL ON UPDATE NO ACTION'
		}),
		column('isPrimary', FALSE_FLAG),
		column('endedAt', TIMESTAMP)
	]
};

/** The read paths of the lists, the boards and the duplicate check, and the keys that are unique where stated. */
const ADDED_INDEXES: Readonly<Record<string, readonly IAddedIndex[]>> = {
	organization_contact: [
		{
			name: 'IDX_organization_contact_org_type_stage',
			columns: ['organizationId', 'contactType', 'leadStageId']
		},
		{ name: 'IDX_organization_contact_org_owner', columns: ['organizationId', 'ownerUserId'] },
		{ name: 'IDX_organization_contact_org_converted', columns: ['organizationId', 'convertedAt'] },
		{ name: 'IDX_organization_contact_org_acquired', columns: ['organizationId', 'acquiredChannel'] },
		{ name: 'IDX_organization_contact_org_campaign', columns: ['organizationId', 'campaignId'] },
		{ name: 'IDX_organization_contact_phone_lookup', columns: ['tenantId', 'phoneKey'] },
		{ name: 'IDX_organization_contact_domain_lookup', columns: ['tenantId', 'websiteDomain'] },
		{ name: 'IDX_organization_contact_org_name_key', columns: ['organizationId', 'nameKey'] },
		{
			name: 'UQ_organization_contact_org_reference',
			columns: ['organizationId', 'reference'],
			notNull: 'reference'
		}
	],
	deal: [
		{ name: 'IDX_deal_org_pipeline', columns: ['organizationId', 'pipelineId', 'outcome', 'stageId'] },
		{ name: 'IDX_deal_org_owner', columns: ['organizationId', 'ownerUserId', 'outcome'] },
		{ name: 'IDX_deal_org_expected_close', columns: ['organizationId', 'expectedCloseDate'] },
		{ name: 'IDX_deal_org_campaign', columns: ['organizationId', 'campaignId'] },
		{ name: 'UQ_deal_org_reference', columns: ['organizationId', 'reference'], notNull: 'reference' },
		{ name: 'UQ_deal_org_external', columns: ['organizationId', 'externalId'], notNull: 'externalId' }
	],
	pipeline: [{ name: 'IDX_pipeline_org_kind_default', columns: ['organizationId', 'kind', 'isDefault'] }],
	contact_buyer: [{ name: 'IDX_contact_buyer_company_primary', columns: ['companyCustomerId', 'isPrimary'] }]
};

/** A membership whose manager's membership is removed stays, and reports to nobody. */
const REPORTS_TO: MigrationForeignKeySpec = {
	name: 'FK_contact_buyer_reports_to',
	column: 'reportsToBuyerId',
	references: 'contact_buyer',
	onDelete: 'SET NULL'
};

const LOCK_KEY = 'gauzy-core:migrations';

/**
 * What the CRM keeps on the contact, person, deal, pipeline, stage and membership records that exist.
 *
 * Additive: new columns that are nullable or defaulted, new indexes, one new foreign key on a new column. No route
 * of today writes any of the columns. Three things are filled for the deals that exist, soft-deleted ones included:
 * the outcome (`OPEN`, by the column's default), the pipeline of the deal's stage, and the probability in percent,
 * which is the 0–5 rating times 20. The one existing column that changes is `organization_contact.notes`, which
 * becomes `text` where it is a `varchar`: its values stay, and it can hold a long description.
 *
 * Every step checks first, so running `up` again issues no DDL and rewrites no filled value; the PostgreSQL run holds
 * the core set's advisory lock. `down` removes the foreign key, the indexes and the columns on PostgreSQL and MySQL;
 * SQLite keeps its additive columns, as every additive column of the platform is kept on the embedded database. `notes`
 * stays `text` everywhere: a shorter column could cut a description written since.
 */
export class AddCrmColumnsToContactsAndDeals1791000051100 implements MigrationInterface {
	name = 'AddCrmColumnsToContactsAndDeals1791000051100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
			for (const added of columns) {
				await addColumnIfMissing(queryRunner, table, added.name, added.type);
			}
		}
		await addForeignKeyIfMissing(queryRunner, REPORTS_TO.references, REPORTS_TO);
		await this.widenNotes(queryRunner, dialect);
		await this.fillExistingDeals(queryRunner, dialect);
		// After the rows are filled, so that no index is kept up to date while they are.
		for (const [table, indexes] of Object.entries(ADDED_INDEXES)) {
			for (const index of indexes) {
				await createIndexIfMissing(queryRunner, table, indexSpecFor(dialect, index));
			}
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const [table, indexes] of Object.entries(ADDED_INDEXES)) {
			for (const index of indexes) {
				if (await hasIndex(queryRunner, table, index.name)) {
					await queryRunner.query(dropIndexDdl(dialect, table, index.name));
				}
			}
		}
		if (dialect === 'sqlite') {
			console.log(chalk.gray(`${this.name}: the embedded database keeps its additive columns.`));
			return;
		}
		if (await hasConstraint(queryRunner, REPORTS_TO.references, REPORTS_TO.name)) {
			await queryRunner.query(dropForeignKeyDdl(dialect, REPORTS_TO.references, REPORTS_TO.name));
		}
		for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
			for (const added of columns) {
				if (await hasColumn(queryRunner, table, added.name)) {
					const tableName = quoteIdentifierFor(dialect, table);
					const columnName = quoteIdentifierFor(dialect, added.name);
					await queryRunner.query(`ALTER TABLE ${tableName} DROP COLUMN ${columnName}`);
				}
			}
		}
	}

	/**
	 * Makes `organization_contact.notes` a `text` column where it is a `varchar`: MySQL holds 255 characters in it. On
	 * PostgreSQL this changes the catalog and rewrites no row. SQLite does not limit a `varchar`.
	 */
	private async widenNotes(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		if (dialect === 'sqlite') {
			return;
		}
		const inThisDatabase = dialect === 'mysql' ? 'DATABASE()' : 'current_schema()';
		const varcharNotes = await queryRunner.query(
			`SELECT 1 FROM information_schema.columns WHERE table_schema = ${inThisDatabase} AND table_name = 'organization_contact' AND column_name = 'notes' AND data_type IN ('varchar', 'character varying')`
		);
		if (!varcharNotes.length) {
			return;
		}
		if (dialect === 'mysql') {
			await queryRunner.query('ALTER TABLE `organization_contact` MODIFY COLUMN `notes` text NULL');
			return;
		}
		await queryRunner.query(`ALTER TABLE "organization_contact" ALTER COLUMN "notes" TYPE text`);
	}

	/**
	 * Fills the pipeline and the percentage of the deals that have none, and leaves a value that is there.
	 *
	 * The rating is limited to its range first: nothing in the database kept an old row inside 0–5, and a percentage
	 * above 999.99 does not fit the column. On MySQL the statement states `updatedAt`, which `ON UPDATE
	 * CURRENT_TIMESTAMP` would otherwise move: nobody edited these deals.
	 */
	private async fillExistingDeals(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		const q = (name: string) => quoteIdentifierFor(dialect, name);
		const pipelineOfStage = `SELECT ${q('pipeline_stage')}.${q('pipelineId')} FROM ${q('pipeline_stage')} WHERE ${q('pipeline_stage')}.${q('id')} = ${q('deal')}.${q('stageId')}`;
		const rating = `CASE WHEN ${q('probability')} < 0 THEN 0 WHEN ${q('probability')} > 5 THEN 5 ELSE ${q('probability')} END`;
		const assignments = [
			`${q('pipelineId')} = COALESCE(${q('pipelineId')}, (${pipelineOfStage}))`,
			`${q('probabilityPercent')} = COALESCE(${q('probabilityPercent')}, (${rating}) * 20)`
		];
		if (dialect === 'mysql') {
			assignments.push(`${q('updatedAt')} = ${q('updatedAt')}`);
		}
		await queryRunner.query(
			`UPDATE ${q('deal')} SET ${assignments.join(', ')} WHERE ${q('pipelineId')} IS NULL OR ${q('probabilityPercent')} IS NULL`
		);
	}
}

/**
 * PostgreSQL and SQLite state in the index that a row without the value is not part of the unique key. MySQL has no
 * such index and needs none: its unique index takes any number of rows without the value.
 */
function indexSpecFor(dialect: MigrationDialect, index: IAddedIndex): MigrationIndexSpec {
	const { name, columns, notNull } = index;
	if (!notNull) {
		return { name, columns };
	}
	if (dialect === 'mysql') {
		return { name, columns, unique: true };
	}
	const where = `"${notNull}" IS NOT NULL`;
	return { name, columns, unique: true, where: { postgres: where, sqlite: where } };
}

function dropIndexDdl(dialect: MigrationDialect, table: string, name: string): string {
	const indexName = quoteIdentifierFor(dialect, name);
	if (dialect === 'mysql') {
		return `DROP INDEX ${indexName} ON ${quoteIdentifierFor(dialect, table)}`;
	}
	return `DROP INDEX ${indexName}`;
}

function dropForeignKeyDdl(dialect: MigrationDialect, table: string, name: string): string {
	const keyword = dialect === 'mysql' ? 'FOREIGN KEY' : 'CONSTRAINT';
	return `ALTER TABLE ${quoteIdentifierFor(dialect, table)} DROP ${keyword} ${quoteIdentifierFor(dialect, name)}`;
}
