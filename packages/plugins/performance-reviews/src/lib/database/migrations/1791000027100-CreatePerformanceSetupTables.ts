import { MigrationInterface, QueryRunner } from 'typeorm';
import { MigrationIndexSpec } from '@gauzy/core';
import { startPerformanceReviewsMigration } from '../performance-reviews-migration-start';
import {
	BOOLEAN,
	createTablesIfMissing,
	dropTables,
	FALSE_DEFAULT,
	INTEGER,
	IPerformanceLiveUnique,
	IPerformanceTableColumn,
	IPerformanceTableSpec,
	JSON_DATA,
	numberDefault,
	TEXT,
	UUID,
	varchar
} from '../performance-reviews-tables';

const NAME: IPerformanceTableColumn = { name: 'name', type: varchar(120) };
const DESCRIPTION: IPerformanceTableColumn = { name: 'description', type: TEXT, nullable: true };

/** A name is used once in an organization, by a row that is not deleted (null-exempt: organizationId). */
function uniqueName(table: string): IPerformanceLiveUnique {
	return { name: `UQ_${table}_org_name`, columns: ['organizationId', 'name'] };
}

function indexOn(table: string, column: string, suffix: string): MigrationIndexSpec {
	return { name: `IDX_${table}_${suffix}`, columns: [column] };
}

/** An area of work templates weight and goals belong to. */
export const FOCUS_AREA_TABLE: IPerformanceTableSpec = {
	name: 'focus_area',
	columns: [NAME, DESCRIPTION],
	liveUniques: [uniqueName('focus_area')]
};

/** What a response rates. A competency names the skill it rates, and stays, without one, when the skill is deleted. */
export const RATING_CRITERION_TABLE: IPerformanceTableSpec = {
	name: 'rating_criterion',
	columns: [
		NAME,
		DESCRIPTION,
		{ name: 'kind', type: varchar(16) },
		{ name: 'skillId', type: UUID, nullable: true },
		{ name: 'examples', type: JSON_DATA, nullable: true }
	],
	indexes: [indexOn('rating_criterion', 'skillId', 'skill')],
	liveUniques: [uniqueName('rating_criterion')],
	foreignKeys: [{ name: 'FK_rating_criterion_skill', column: 'skillId', references: 'skill', onDelete: 'SET NULL' }]
};

/** The points of a rating and the bands that turn a score into one of them; one scale of an organization is its default. */
export const RATING_SCALE_TABLE: IPerformanceTableSpec = {
	name: 'rating_scale',
	columns: [
		NAME,
		{ name: 'points', type: JSON_DATA },
		{ name: 'bands', type: JSON_DATA },
		{ name: 'isDefault', type: BOOLEAN, default: FALSE_DEFAULT }
	],
	indexes: [{ name: 'IDX_rating_scale_org_default', columns: ['organizationId', 'isDefault'] }],
	liveUniques: [uniqueName('rating_scale')],
	liveDefault: { name: 'UQ_rating_scale_default', columns: ['organizationId'] }
};

/**
 * What a review is made of. A scale a template uses is deactivated instead of deleted, so its foreign key only acts
 * when a whole organization is deleted, and then the template goes as well.
 */
export const REVIEW_TEMPLATE_TABLE: IPerformanceTableSpec = {
	name: 'review_template',
	columns: [
		NAME,
		DESCRIPTION,
		{ name: 'scaleId', type: UUID },
		{ name: 'focusAreas', type: JSON_DATA },
		{ name: 'selfCriteria', type: JSON_DATA },
		{ name: 'reviewerCriteria', type: JSON_DATA },
		{ name: 'questions', type: JSON_DATA, nullable: true },
		{ name: 'responseKinds', type: JSON_DATA },
		{ name: 'includeCompetencies', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'version', type: INTEGER, default: numberDefault(1) }
	],
	indexes: [indexOn('review_template', 'scaleId', 'scale')],
	liveUniques: [uniqueName('review_template')],
	foreignKeys: [
		{ name: 'FK_review_template_scale', column: 'scaleId', references: 'rating_scale', onDelete: 'CASCADE' }
	]
};

/**
 * The template a position, or one level within it, is reviewed on. `matchKey` holds the position and the level, or
 * `*` for every level, so one match has one template (null-exempt: organizationId).
 */
export const REVIEW_TEMPLATE_POSITION_TABLE: IPerformanceTableSpec = {
	name: 'review_template_position',
	columns: [
		{ name: 'templateId', type: UUID },
		{ name: 'organizationPositionId', type: UUID },
		{ name: 'employeeLevelId', type: UUID, nullable: true },
		{ name: 'matchKey', type: varchar(80) }
	],
	indexes: [
		indexOn('review_template_position', 'templateId', 'template'),
		indexOn('review_template_position', 'organizationPositionId', 'position'),
		indexOn('review_template_position', 'employeeLevelId', 'level')
	],
	liveUniques: [{ name: 'UQ_review_template_position_org_match', columns: ['organizationId', 'matchKey'] }],
	foreignKeys: [
		{
			name: 'FK_review_template_position_template',
			column: 'templateId',
			references: 'review_template',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_review_template_position_position',
			column: 'organizationPositionId',
			references: 'organization_position',
			onDelete: 'CASCADE'
		},
		{
			name: 'FK_review_template_position_level',
			column: 'employeeLevelId',
			references: 'employee_level',
			onDelete: 'CASCADE'
		}
	]
};

/** The tables of this migration, each after the ones its foreign keys name. */
export const PERFORMANCE_SETUP_TABLES: readonly IPerformanceTableSpec[] = [
	FOCUS_AREA_TABLE,
	RATING_CRITERION_TABLE,
	RATING_SCALE_TABLE,
	REVIEW_TEMPLATE_TABLE,
	REVIEW_TEMPLATE_POSITION_TABLE
];

/**
 * Creates the tables of the performance setup: focus areas, rating criteria, rating scales, review templates and the
 * positions a template is the default of. No table of the platform changes. Running it again changes nothing.
 */
export class CreatePerformanceSetupTables1791000027100 implements MigrationInterface {
	name = 'CreatePerformanceSetupTables1791000027100';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startPerformanceReviewsMigration(queryRunner);
		await createTablesIfMissing(queryRunner, PERFORMANCE_SETUP_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startPerformanceReviewsMigration(queryRunner);
		await dropTables(queryRunner, PERFORMANCE_SETUP_TABLES);
	}
}
