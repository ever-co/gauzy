import { MigrationInterface, QueryRunner } from 'typeorm';
import * as chalk from 'chalk';
import {
	MigrationDialect,
	MigrationForeignKeySpec,
	addForeignKeyIfMissing,
	hasColumn,
	hasConstraint,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor
} from '@gauzy/core';

/** A core item column that names a catalogue row, and its foreign key. */
interface ICoreItemReference {
	readonly table: string;
	readonly foreignKey: MigrationForeignKeySpec;
}

/** Deleting the catalogue row clears the reference: a brand or an attribute never takes an item with it. */
function clearedOnDelete(table: string, column: string, target: string, name: string): ICoreItemReference {
	return {
		table,
		foreignKey: { name, column, references: target, onDelete: 'SET NULL' }
	};
}

const CORE_ITEM_REFERENCES: readonly ICoreItemReference[] = [
	clearedOnDelete('product', 'brandId', 'brand', 'FK_product_brand'),
	clearedOnDelete('product_option_group', 'attributeId', 'item_attribute', 'FK_product_option_group_attribute'),
	clearedOnDelete('product_option', 'attributeValueId', 'item_attribute_value', 'FK_product_option_attribute_value')
];

const LOCK_KEY = 'gauzy-catalog:migrations';

/** Sets to null every id of the column that names no row of its target, so the key can be added. */
function clearDanglingIdsSql(dialect: MigrationDialect, reference: ICoreItemReference): string {
	const quote = (name: string) => quoteIdentifierFor(dialect, name);
	const table = quote(reference.table);
	const column = quote(reference.foreignKey.column);
	const target = quote(reference.foreignKey.references);
	const qualifiedColumn = `${table}.${column}`;
	const targetRow = `SELECT 1 FROM ${target} WHERE ${target}.${quote('id')} = ${qualifiedColumn}`;
	return `UPDATE ${table} SET ${column} = NULL WHERE ${qualifiedColumn} IS NOT NULL AND NOT EXISTS (${targetRow})`;
}

function dropForeignKeyDdl(dialect: MigrationDialect, reference: ICoreItemReference): string {
	const table = quoteIdentifierFor(dialect, reference.table);
	const constraint = quoteIdentifierFor(dialect, reference.foreignKey.name);
	if (dialect === 'mysql') {
		return `ALTER TABLE ${table} DROP FOREIGN KEY ${constraint}`;
	}
	return `ALTER TABLE ${table} DROP CONSTRAINT ${constraint}`;
}

/**
 * The foreign keys of the core item columns that name catalogue rows: an item's brand, and the attribute and the
 * attribute value an option group and an option stand for. `ExtendItemMasterColumns1791000022900` adds those
 * columns without a key, because a core migration never waits for a plugin table; this set creates the targets,
 * so it adds the keys, after both.
 *
 * Each key is `ON DELETE SET NULL`: deleting a brand, an attribute or a value clears the reference and keeps the
 * item, the option group and the option. Before adding a key, an id that names no row of its target is set to
 * null; nothing writes these columns yet, so on a real database the step changes no row.
 *
 * SQLite cannot add a foreign key to an existing table, and rebuilding a core table from a migration deletes the
 * rows that reference it (`AddMeasurementAndTermForeignKeys1791000000175`). So SQLite gets no key, as in
 * `AddTaxCategoryForeignKeys1791000000150`: its ids are cleared the same way, and the rule stays with the
 * services, as on every SQLite column the platform could not give a key.
 *
 * Every step checks first, so running `up` again issues no DDL and changes no row. `down` drops the keys and
 * nothing else; SQLite has none to drop.
 */
export class AddItemMasterForeignKeys1791000022910 implements MigrationInterface {
	name = 'AddItemMasterForeignKeys1791000022910';

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		await lockMigrations(queryRunner, LOCK_KEY);

		switch (migrationDialect(queryRunner)) {
			case 'postgres':
				await this.postgresUpQueryRunner(queryRunner);
				break;
			case 'mysql':
				await this.mysqlUpQueryRunner(queryRunner);
				break;
			case 'sqlite':
				await this.sqliteUpQueryRunner(queryRunner);
				break;
		}
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' reverting changes!'));
		const dialect = migrationDialect(queryRunner);
		await lockMigrations(queryRunner, LOCK_KEY);

		for (const reference of [...CORE_ITEM_REFERENCES].reverse()) {
			if (!(await hasConstraint(queryRunner, reference.table, reference.foreignKey.name))) {
				continue;
			}
			await queryRunner.query(dropForeignKeyDdl(dialect, reference));
		}
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addReferences(queryRunner, 'postgres');
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addReferences(queryRunner, 'mysql');
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.addReferences(queryRunner, 'sqlite');
		console.log(
			chalk.gray(
				`${this.name}: SQLite cannot add a key to an existing table; the item references are left to the services.`
			)
		);
	}

	/** `hasConstraint` answers false on SQLite and `addForeignKeyIfMissing` skips it, so SQLite only clears ids. */
	private async addReferences(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		for (const reference of CORE_ITEM_REFERENCES) {
			if (!(await this.holdsBothEnds(queryRunner, reference))) {
				continue;
			}
			if (await hasConstraint(queryRunner, reference.table, reference.foreignKey.name)) {
				continue;
			}
			await queryRunner.query(clearDanglingIdsSql(dialect, reference));
			await addForeignKeyIfMissing(queryRunner, reference.table, reference.foreignKey);
		}
	}

	/** Whether the core column and the catalogue table it names both exist. */
	private async holdsBothEnds(queryRunner: QueryRunner, reference: ICoreItemReference): Promise<boolean> {
		const hasTarget = await queryRunner.hasTable(reference.foreignKey.references);
		const hasTable = await queryRunner.hasTable(reference.table);
		if (!hasTarget || !hasTable) {
			return false;
		}
		return hasColumn(queryRunner, reference.table, reference.foreignKey.column);
	}
}
