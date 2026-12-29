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

const TABLE = 'warehouse';

const LOCK_KEY = 'gauzy-core:migrations';

const UUID: MigrationColumnType = { postgres: 'uuid', mysql: 'varchar(36) NULL', sqlite: 'varchar' };

const FALSE_FLAG: MigrationColumnType = {
	postgres: 'boolean NOT NULL DEFAULT false',
	mysql: 'tinyint NOT NULL DEFAULT 0',
	sqlite: 'boolean NOT NULL DEFAULT (0)'
};

function varchar(length: number): MigrationColumnType {
	return {
		postgres: `character varying(${length})`,
		mysql: `varchar(${length}) NULL`,
		sqlite: `varchar(${length})`
	};
}

/**
 * At most one owner per location. The rule comes with the second owner column, because SQLite takes a check on an
 * existing table only with a new column. MySQL refuses a check on a column a foreign key sets to null, so there the
 * rule is `SingleLocationOwnerConstraint` alone.
 */
const SINGLE_OWNER_CHECK =
	'CONSTRAINT "CHK_warehouse_single_owner" CHECK ("ownerContactId" IS NULL OR "ownerVendorId" IS NULL)';

const COLUMNS: ReadonlyArray<readonly [name: string, type: MigrationColumnType]> = [
	['parentId', UUID],
	['isGroup', FALSE_FLAG],
	['path', varchar(1024)],
	['isNonSellable', FALSE_FLAG],
	['nonSellablePurpose', varchar(24)],
	['inTransitWarehouseId', UUID],
	['expectedTransitDays', { postgres: 'integer', mysql: 'int NULL', sqlite: 'integer' }],
	['ownerContactId', UUID],
	[
		'ownerVendorId',
		{
			postgres: `uuid ${SINGLE_OWNER_CHECK}`,
			mysql: 'varchar(36) NULL',
			sqlite: `varchar ${SINGLE_OWNER_CHECK}`
		}
	]
];

/**
 * MySQL has no partial index: its unique index adds this generated column, `'0'` on a live row and the row's own id
 * once it is deleted, so only live rows collide.
 */
const MYSQL_DELETED_KEY = 'deletedKey';

const MYSQL_DELETED_KEY_TYPE: MigrationColumnType = {
	postgres: '',
	mysql: "varchar(36) GENERATED ALWAYS AS (IF(`deletedAt` IS NULL, '0', `id`)) STORED",
	sqlite: ''
};

const LIVE_PURPOSES = '"parentId" IS NOT NULL AND "nonSellablePurpose" IS NOT NULL AND "deletedAt" IS NULL';

const FOREIGN_KEYS: readonly MigrationForeignKeySpec[] = [
	{ name: 'FK_warehouse_parent', column: 'parentId', references: TABLE, onDelete: 'RESTRICT' },
	{ name: 'FK_warehouse_in_transit', column: 'inTransitWarehouseId', references: TABLE, onDelete: 'SET NULL' },
	{
		name: 'FK_warehouse_owner_contact',
		column: 'ownerContactId',
		references: 'organization_contact',
		onDelete: 'SET NULL'
	},
	{
		name: 'FK_warehouse_owner_vendor',
		column: 'ownerVendorId',
		references: 'organization_vendor',
		onDelete: 'SET NULL'
	}
];

/** The children of a group, and one live location per parent and non-sellable purpose. */
function indexes(dialect: MigrationDialect): MigrationIndexSpec[] {
	const purposeColumns = ['parentId', 'nonSellablePurpose'];
	const purposeIndex: MigrationIndexSpec =
		dialect === 'mysql'
			? { name: 'UQ_warehouse_parent_purpose', columns: [...purposeColumns, MYSQL_DELETED_KEY], unique: true }
			: {
					name: 'UQ_warehouse_parent_purpose',
					columns: purposeColumns,
					unique: true,
					where: { postgres: LIVE_PURPOSES, sqlite: LIVE_PURPOSES }
				};
	return [{ name: 'IDX_warehouse_org_parent', columns: ['organizationId', 'parentId'] }, purposeIndex];
}

/**
 * The columns that turn the warehouses of an organization into a tree of stock locations: the group a location
 * belongs to, whether it is a group, whether its stock may be sold and what it is for otherwise, its in-transit
 * location, and the customer or supplier it belongs to.
 *
 * Additive only: every column is nullable or defaults to `false`, so each existing warehouse stays a sellable location
 * of its own, at the top of the tree. The new location kind `TRANSIT` needs no step: `warehouse.type` is a plain
 * `varchar(16)` on every database.
 *
 * SQLite cannot add a foreign key to an existing table without rebuilding it, so it gets none, like the other columns
 * added to core tables; the rules the keys state are left to the services there.
 *
 * Every step checks first, so running `up` again issues no DDL; the PostgreSQL run holds the core set's advisory
 * lock. `down` drops the keys, indexes and columns on PostgreSQL and MySQL; SQLite keeps its additive columns.
 */
export class AddStockLocationTree1791000085900 implements MigrationInterface {
	name = 'AddStockLocationTree1791000085900';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const [name, type] of COLUMNS) {
			await addColumnIfMissing(queryRunner, TABLE, name, type);
		}
		if (dialect === 'mysql') {
			await addColumnIfMissing(queryRunner, TABLE, MYSQL_DELETED_KEY, MYSQL_DELETED_KEY_TYPE);
		}
		for (const index of indexes(dialect)) {
			await createIndexIfMissing(queryRunner, TABLE, index);
		}
		for (const foreignKey of FOREIGN_KEYS) {
			await addForeignKeyIfMissing(queryRunner, TABLE, foreignKey);
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		if (dialect === 'sqlite') {
			console.log(chalk.gray(`${this.name}: the embedded database keeps its additive columns.`));
			return;
		}
		const table = quoteIdentifierFor(dialect, TABLE);
		// The keys first: MySQL drops neither an index nor a column that a foreign key still uses.
		for (const { name } of FOREIGN_KEYS) {
			if (await hasConstraint(queryRunner, TABLE, name)) {
				const kind = dialect === 'mysql' ? 'FOREIGN KEY' : 'CONSTRAINT';
				await queryRunner.query(`ALTER TABLE ${table} DROP ${kind} ${quoteIdentifierFor(dialect, name)}`);
			}
		}
		for (const { name } of indexes(dialect)) {
			if (await hasIndex(queryRunner, TABLE, name)) {
				const onTable = dialect === 'mysql' ? ` ON ${table}` : '';
				await queryRunner.query(`DROP INDEX ${quoteIdentifierFor(dialect, name)}${onTable}`);
			}
		}
		const columns = COLUMNS.map(([name]) => name);
		if (dialect === 'mysql') {
			columns.push(MYSQL_DELETED_KEY);
		}
		for (const name of columns) {
			if (await hasColumn(queryRunner, TABLE, name)) {
				await queryRunner.query(`ALTER TABLE ${table} DROP COLUMN ${quoteIdentifierFor(dialect, name)}`);
			}
		}
	}
}
