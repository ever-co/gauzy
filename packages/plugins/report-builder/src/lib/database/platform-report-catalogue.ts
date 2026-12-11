import { DataSource, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor } from '@gauzy/core';
import {
	IPlatformCatalogueReport,
	PLATFORM_CATALOGUE_REPORTS,
	PLATFORM_REPORT_CATEGORY
} from '../report-builder.catalogue';
import { parameterFor, parameterListFor, startReportBuilderMigration } from './report-builder-migration-start';
import { withReportBuilderMysqlLock } from './report-builder-mysql-lock';

const CATEGORY_COLUMNS = ['id', 'name', 'iconClass', 'featureKey'];
const REPORT_COLUMNS = ['id', 'name', 'slug', 'description', 'iconClass', 'categoryId'];

/**
 * Files the "Platform" category and its reports into the core report catalogue.
 *
 * Each row is written only when it is absent: the category by its fixed id, a report by its fixed id, or when a live
 * report already has its slug (a report filed by hand keeps it). Running it again writes nothing. Two processes
 * starting together run it one after the other: under the set's lock on PostgreSQL, under the database's named lock
 * on MySQL.
 *
 * @param queryRunner The query runner to write through, in a transaction for the PostgreSQL lock to hold.
 */
export async function filePlatformReportCatalogue(queryRunner: QueryRunner): Promise<void> {
	const dialect = await startReportBuilderMigration(queryRunner);
	await withReportBuilderMysqlLock(queryRunner, () => seedCatalogue(queryRunner, dialect));
}

/**
 * Files the "Platform" category and its reports again after a seed rebuilt the report catalogue, which removed the rows
 * the plugin's migration filed. It writes what the migration writes, in a transaction of its own on the seed's data
 * source.
 *
 * @param dataSource The data source the seed writes through.
 */
export async function refilePlatformReportCatalogue(dataSource: DataSource): Promise<void> {
	const queryRunner = dataSource.createQueryRunner();
	try {
		await queryRunner.startTransaction();
		await filePlatformReportCatalogue(queryRunner);
		await queryRunner.commitTransaction();
	} catch (error) {
		if (queryRunner.isTransactionActive) {
			await queryRunner.rollbackTransaction();
		}
		throw error;
	} finally {
		await queryRunner.release();
	}
}

/** Writes the category and each report that is absent. */
async function seedCatalogue(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const hasCategory = await hasRowWithId(queryRunner, dialect, 'report_category', PLATFORM_REPORT_CATEGORY.id);
	if (!hasCategory) {
		await insertCategory(queryRunner, dialect);
	}
	for (const report of PLATFORM_CATALOGUE_REPORTS) {
		const isPresent = await isReportPresent(queryRunner, dialect, report);
		if (!isPresent) {
			await insertReport(queryRunner, dialect, report);
		}
	}
}

/** Whether `table` holds a row with that id, soft-deleted or not. */
async function hasRowWithId(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	table: string,
	id: string
): Promise<boolean> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const rows: unknown[] = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q(table)} WHERE ${q('id')} = ${parameterFor(dialect, 1)}`,
		[id]
	);
	return rows.length > 0;
}

/** Whether the report was written already, or a live report holds its slug. */
async function isReportPresent(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	report: IPlatformCatalogueReport
): Promise<boolean> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const sameId = `${q('id')} = ${parameterFor(dialect, 1)}`;
	const liveSameSlug = `(${q('slug')} = ${parameterFor(dialect, 2)} AND ${q('deletedAt')} IS NULL)`;
	const rows: unknown[] = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('report')} WHERE ${sameId} OR ${liveSameSlug}`,
		[report.id, report.slug]
	);
	return rows.length > 0;
}

/** `INSERT INTO <table> (<columns>) VALUES (<parameters>)`, spelled for the dialect. */
function insertStatement(dialect: MigrationDialect, table: string, columns: readonly string[]): string {
	const quotedColumns = columns.map((column) => quoteIdentifierFor(dialect, column)).join(', ');
	const parameters = parameterListFor(dialect, columns.length);
	return `INSERT INTO ${quoteIdentifierFor(dialect, table)} (${quotedColumns}) VALUES (${parameters})`;
}

async function insertCategory(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const { id, name, iconClass, featureKey } = PLATFORM_REPORT_CATEGORY;
	await queryRunner.query(insertStatement(dialect, 'report_category', CATEGORY_COLUMNS), [
		id,
		name,
		iconClass,
		featureKey
	]);
}

async function insertReport(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	report: IPlatformCatalogueReport
): Promise<void> {
	const { id, name, slug, description, iconClass } = report;
	await queryRunner.query(insertStatement(dialect, 'report', REPORT_COLUMNS), [
		id,
		name,
		slug,
		description,
		iconClass,
		PLATFORM_REPORT_CATEGORY.id
	]);
}
