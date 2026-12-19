import { MigrationInterface, QueryRunner } from 'typeorm';
import { randomUUID } from 'node:crypto';
import * as chalk from 'chalk';
import {
	MigrationDialect,
	hasColumn,
	lockMigrations,
	migrationDialect,
	quoteIdentifierFor,
	withDatabaseScopedMysqlLock
} from '@gauzy/core';
import { ItemBarcodeType } from '../../item-master.types';

const LOCK_KEY = 'gauzy-catalog:migrations';

/** Variants copied per statement: six parameters a row stay below the parameter limit of every database. */
const BATCH_SIZE = 100;

/** A variant whose legacy barcode becomes its primary barcode row. */
interface IBarcodeHolder {
	readonly variantId: string;
	readonly tenantId: string | null;
	readonly organizationId: string | null;
	readonly code: string;
}

interface IBarcodeSql {
	readonly quote: (name: string) => string;
	readonly parameter: (position: number) => string;
}

interface IBarcodeQuery {
	readonly text: string;
	readonly parameters: string[];
}

function barcodeSql(dialect: MigrationDialect): IBarcodeSql {
	const quote = (name: string) => quoteIdentifierFor(dialect, name);
	if (dialect === 'postgres') {
		return { quote, parameter: (position: number) => `$${position}` };
	}
	return { quote, parameter: () => '?' };
}

/** A live variant that has a barcode in its legacy column. */
function liveVariantWithBarcode(sql: IBarcodeSql, alias: string): string {
	const { quote } = sql;
	const barcode = `${alias}.${quote('barcode')}`;
	return `${alias}.${quote('deletedAt')} IS NULL AND ${barcode} IS NOT NULL AND ${barcode} <> ''`;
}

/**
 * The next page of variants to copy, the first `pageSize` after the variant `after` in the order of their ids: each
 * the oldest live holder of its barcode in its organization, without a barcode row of its own, and whose code no live
 * barcode row of the organization holds. A variant left out keeps its column as it is and reads on the drift list.
 * The ids order the pages because the primary key serves both the order and the position; which holder is the oldest
 * is decided by the conditions, never by the page a variant falls on.
 */
function holdersPageQuery(sql: IBarcodeSql, pageSize: number, after: string | null): IBarcodeQuery {
	const { quote } = sql;
	const variant = quote('product_variant');
	const barcodes = quote('item_barcode');
	const column = (alias: string, name: string) => `${alias}.${quote(name)}`;
	const hasOwnRow = `SELECT 1 FROM ${barcodes} b WHERE ${column('b', 'variantId')} = ${column('v', 'id')} AND ${column('b', 'deletedAt')} IS NULL`;
	const codeTaken = `SELECT 1 FROM ${barcodes} b WHERE ${column('b', 'code')} = ${column('v', 'barcode')} AND ${column('b', 'organizationId')} = ${column('v', 'organizationId')} AND ${column('b', 'deletedAt')} IS NULL`;
	const createdBefore = `${column('o', 'createdAt')} < ${column('v', 'createdAt')}`;
	const sameMomentLowerId = `${column('o', 'createdAt')} = ${column('v', 'createdAt')} AND ${column('o', 'id')} < ${column('v', 'id')}`;
	const olderHolder = `SELECT 1 FROM ${variant} o WHERE ${column('o', 'barcode')} = ${column('v', 'barcode')} AND ${column('o', 'organizationId')} = ${column('v', 'organizationId')} AND ${column('o', 'deletedAt')} IS NULL AND (${createdBefore} OR (${sameMomentLowerId}))`;
	const selected = [
		`${column('v', 'id')} AS ${quote('variantId')}`,
		`${column('v', 'tenantId')} AS ${quote('tenantId')}`,
		`${column('v', 'organizationId')} AS ${quote('organizationId')}`,
		`${column('v', 'barcode')} AS ${quote('code')}`
	].join(', ');
	const conditions = [
		liveVariantWithBarcode(sql, 'v'),
		`NOT EXISTS (${hasOwnRow})`,
		`NOT EXISTS (${codeTaken})`,
		`NOT EXISTS (${olderHolder})`
	];
	const parameters: string[] = [];
	if (after !== null) {
		parameters.push(after);
		conditions.push(`${column('v', 'id')} > ${sql.parameter(1)}`);
	}
	const where = conditions.join(' AND ');
	const text = `SELECT ${selected} FROM ${variant} v WHERE ${where} ORDER BY ${column('v', 'id')} LIMIT ${pageSize}`;
	return { text, parameters };
}

/**
 * The barcode drift list: live variants whose legacy barcode is not the code of a live primary barcode row of their
 * own. After this migration it holds the variants whose barcode an older variant of their organization keeps.
 */
export function barcodeDriftQuery(dialect: MigrationDialect): string {
	const sql = barcodeSql(dialect);
	const { quote } = sql;
	const column = (alias: string, name: string) => `${alias}.${quote(name)}`;
	const primaryRow = `SELECT 1 FROM ${quote('item_barcode')} b WHERE ${column('b', 'variantId')} = ${column('v', 'id')} AND ${column('b', 'code')} = ${column('v', 'barcode')} AND ${column('b', 'isPrimary')} = true AND ${column('b', 'deletedAt')} IS NULL`;
	return `SELECT ${column('v', 'id')} AS ${quote('variantId')} FROM ${quote('product_variant')} v WHERE ${liveVariantWithBarcode(sql, 'v')} AND NOT EXISTS (${primaryRow}) ORDER BY ${column('v', 'createdAt')}, ${column('v', 'id')}`;
}

function insertBarcodesStatement(sql: IBarcodeSql, rowCount: number): string {
	const { quote, parameter } = sql;
	const columns = ['id', 'tenantId', 'organizationId', 'variantId', 'code', 'type', 'isPrimary'].map(quote);
	const rows: string[] = [];
	for (let row = 0; row < rowCount; row++) {
		const first = row * 6;
		const values = [1, 2, 3, 4, 5, 6].map((offset) => parameter(first + offset));
		rows.push(`(${values.join(', ')}, true)`);
	}
	return `INSERT INTO ${quote('item_barcode')} (${columns.join(', ')}) VALUES ${rows.join(', ')}`;
}

function insertParameters(holders: readonly IBarcodeHolder[]): Array<string | null> {
	return holders.flatMap((holder) => [
		randomUUID(),
		holder.tenantId,
		holder.organizationId,
		holder.variantId,
		holder.code,
		ItemBarcodeType.INTERNAL
	]);
}

/**
 * Copies each variant's legacy `barcode` into `item_barcode` as its primary barcode, of type internal (no check
 * digit), as the variant forms store it.
 *
 * It writes the new table only: `product_variant.barcode` is never changed, so every existing route reads the same
 * value. A barcode two live variants of one organization share is copied for the oldest of them; the others keep
 * their column and read on the drift list (`barcodeDriftQuery`) until a manager resolves them. A variant that already
 * has a barcode row, and a code another row of the organization already holds, are left as they are, so running
 * `up` again copies nothing twice. The variants are read once, page after page, each page starting after the last
 * variant of the one before. The PostgreSQL run holds the catalogue set's advisory lock and the MySQL run its named
 * lock around the reads and the inserts.
 *
 * `down` changes nothing: the rows it would remove cannot be told from the barcodes managers added since, and the
 * table goes with `CreateItemMasterTables1791000022110` when that is reverted.
 */
export class BackfillItemBarcodes1791000022130 implements MigrationInterface {
	name = 'BackfillItemBarcodes1791000022130';

	/** How many variants one read returns at most; they are inserted `BATCH_SIZE` rows a statement. */
	pageSize = 1000;

	public async up(queryRunner: QueryRunner): Promise<void> {
		console.log(chalk.yellow(this.name + ' start running!'));
		const dialect = migrationDialect(queryRunner);
		if (!(await this.hasBarcodeColumns(queryRunner))) {
			console.log(chalk.gray(`${this.name}: no variant barcode column or barcode table, nothing to copy.`));
			return;
		}
		await lockMigrations(queryRunner, LOCK_KEY);

		switch (dialect) {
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

	public async down(): Promise<void> {
		console.log(chalk.yellow(`${this.name}: the copied barcodes are kept.`));
	}

	public async postgresUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.copyBarcodes(queryRunner, 'postgres');
	}

	public async mysqlUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		// MySQL has no transaction-scoped advisory lock, and this step reads and then inserts.
		await withDatabaseScopedMysqlLock(queryRunner, LOCK_KEY, () => this.copyBarcodes(queryRunner, 'mysql'));
	}

	public async sqliteUpQueryRunner(queryRunner: QueryRunner): Promise<void> {
		await this.copyBarcodes(queryRunner, 'sqlite');
	}

	private async hasBarcodeColumns(queryRunner: QueryRunner): Promise<boolean> {
		const hasBarcodeTable = await queryRunner.hasTable('item_barcode');
		const hasVariantTable = await queryRunner.hasTable('product_variant');
		if (!hasBarcodeTable || !hasVariantTable) {
			return false;
		}
		return hasColumn(queryRunner, 'product_variant', 'barcode');
	}

	private async copyBarcodes(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
		const sql = barcodeSql(dialect);
		let copied = 0;
		let after: string | null = null;
		for (;;) {
			const holders = await this.nextHolders(queryRunner, sql, after);
			await this.insertBarcodes(queryRunner, sql, holders);
			copied += holders.length;
			const isLastPage = holders.length < this.pageSize;
			if (isLastPage) {
				break;
			}
			after = holders[holders.length - 1].variantId;
		}
		const drift: unknown[] = await queryRunner.query(barcodeDriftQuery(dialect));
		console.log(
			chalk.yellow(`${this.name}: ${copied} barcode(s) copied, ${drift.length} variant(s) on the drift list.`)
		);
	}

	private async nextHolders(
		queryRunner: QueryRunner,
		sql: IBarcodeSql,
		after: string | null
	): Promise<IBarcodeHolder[]> {
		const query = holdersPageQuery(sql, this.pageSize, after);
		return queryRunner.query(query.text, query.parameters);
	}

	private async insertBarcodes(
		queryRunner: QueryRunner,
		sql: IBarcodeSql,
		holders: readonly IBarcodeHolder[]
	): Promise<void> {
		for (let start = 0; start < holders.length; start += BATCH_SIZE) {
			const batch = holders.slice(start, start + BATCH_SIZE);
			await queryRunner.query(insertBarcodesStatement(sql, batch.length), insertParameters(batch));
		}
	}
}
