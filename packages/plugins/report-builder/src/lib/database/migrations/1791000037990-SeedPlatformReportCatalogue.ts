import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationDialect, quoteIdentifierFor } from '@gauzy/core';
import { PLATFORM_CATALOGUE_REPORTS, PLATFORM_REPORT_CATEGORY } from '../../report-builder.catalogue';
import { filePlatformReportCatalogue } from '../platform-report-catalogue';
import { parameterFor, parameterListFor, startReportBuilderMigration } from '../report-builder-migration-start';
import { withReportBuilderMysqlLock } from '../report-builder-mysql-lock';

/**
 * Files the "Platform" category and its reports into the core report catalogue.
 *
 * The catalogue is shared by every tenant, so the category carries `FEATURE_REPORT_BUILDER` in the shared catalogue
 * feature filter (`featureKey`, added by the core migration `AddReportCategoryFeatureKey1791000037900`, which sorts
 * before this one): the Reports page, the Reports menu and a new organization's report switches list it and its
 * reports only for tenants with the feature on, and stay exactly as today for every other tenant. The reports carry
 * no key of their own and follow their category's.
 *
 * Each row is written only when it is absent: the category by its fixed id, a report by its fixed id, or when a live
 * report already has its slug (a report filed by hand keeps it). Running it again writes nothing. Two processes
 * starting together run it one after the other: under the set's lock on PostgreSQL, under the database's named lock
 * on MySQL.
 *
 * Reverting it removes the rows it wrote, and only while nothing refers to them: no organization holds a report
 * switch for one of its reports, and no other report is filed under its category. Otherwise it changes nothing.
 */
export class SeedPlatformReportCatalogue1791000037990 implements MigrationInterface {
	name = 'SeedPlatformReportCatalogue1791000037990';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await filePlatformReportCatalogue(queryRunner);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		const dialect = await startReportBuilderMigration(queryRunner);
		await withReportBuilderMysqlLock(queryRunner, () => removeUnreferencedCatalogue(queryRunner, dialect));
	}
}

/** Removes the reports and the category this seed writes, unless anything refers to them. */
async function removeUnreferencedCatalogue(queryRunner: QueryRunner, dialect: MigrationDialect): Promise<void> {
	const reportIds = PLATFORM_CATALOGUE_REPORTS.map((report) => report.id);
	const hasSwitches = await hasReportSwitches(queryRunner, dialect, reportIds);
	if (hasSwitches) {
		return;
	}
	const hasOtherReports = await hasOtherReportsInCategory(queryRunner, dialect, reportIds);
	if (hasOtherReports) {
		return;
	}
	await deleteByIds(queryRunner, dialect, 'report', reportIds);
	await deleteByIds(queryRunner, dialect, 'report_category', [PLATFORM_REPORT_CATEGORY.id]);
}

/** Whether any organization holds a report switch, live or soft-deleted, for one of the reports. */
async function hasReportSwitches(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	reportIds: readonly string[]
): Promise<boolean> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const rows: unknown[] = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('report_organization')} WHERE ${q('reportId')} IN (${parameterListFor(dialect, reportIds.length)})`,
		[...reportIds]
	);
	return rows.length > 0;
}

/** Whether a report other than this seed's, live or soft-deleted, is filed under the category. */
async function hasOtherReportsInCategory(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	reportIds: readonly string[]
): Promise<boolean> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	const inCategory = `${q('categoryId')} = ${parameterFor(dialect, 1)}`;
	const notSeeded = `${q('id')} NOT IN (${parameterListFor(dialect, reportIds.length, 2)})`;
	const rows: unknown[] = await queryRunner.query(
		`SELECT ${q('id')} FROM ${q('report')} WHERE ${inCategory} AND ${notSeeded}`,
		[PLATFORM_REPORT_CATEGORY.id, ...reportIds]
	);
	return rows.length > 0;
}

async function deleteByIds(
	queryRunner: QueryRunner,
	dialect: MigrationDialect,
	table: string,
	ids: readonly string[]
): Promise<void> {
	const q = (name: string) => quoteIdentifierFor(dialect, name);
	await queryRunner.query(`DELETE FROM ${q(table)} WHERE ${q('id')} IN (${parameterListFor(dialect, ids.length)})`, [
		...ids
	]);
}
