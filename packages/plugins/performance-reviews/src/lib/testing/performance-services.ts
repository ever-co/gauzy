import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EntityCaseNamingStrategy, MikroORM } from '@mikro-orm/core';
import { SoftDeleteHandler } from 'mikro-orm-soft-delete';
import { ClsServiceManager } from 'nestjs-cls';
import { DataSource, Repository } from 'typeorm';
import { ID, IPerformanceScope, RolesEnum } from '@gauzy/contracts';
import {
	EmployeeLevel,
	Goal,
	GoalKPI,
	KeyResult,
	MultiORMEnum,
	Organization,
	OrganizationPosition,
	RequestContext,
	Skill,
	Tenant
} from '@gauzy/core';
import { TypeOrmCompatibleBetterSqliteDriver, TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { CrudService } from '@gauzy/core/src/lib/core/crud/crud.service';
import { GOAL_PERFORMANCE_TABLES } from '../database/migrations/1791000027110-CreateGoalPerformanceTables';
import { PERFORMANCE_SETUP_TABLES } from '../database/migrations/1791000027100-CreatePerformanceSetupTables';
import { GoalPerformanceService } from '../goals/goal-performance.service';
import { PERFORMANCE_REVIEWS_ENTITIES } from '../performance-reviews.entities';
import { PERFORMANCE_REVIEWS_REPOSITORIES } from '../performance-reviews.repositories';
import { FocusAreaService } from '../setup/focus-area.service';
import { PerformanceFirstEnableService } from '../setup/performance-first-enable.service';
import { RatingCriterionService } from '../setup/rating-criterion.service';
import { RatingScaleService } from '../setup/rating-scale.service';
import { ReviewTemplateService } from '../templates/review-template.service';
import { ACME, createPlatformTables, insertRow, runTableMigrations } from './performance-database';

type EntityClass = new () => object;

const CORE_ENTITIES = [Tenant, Organization, Skill, OrganizationPosition, EmployeeLevel, Goal, KeyResult, GoalKPI];
const ENTITIES = [...CORE_ENTITIES, ...PERFORMANCE_REVIEWS_ENTITIES] as unknown as EntityClass[];

/** Both ORMs, for `describe.each`. */
export const BOTH_ORMS = [
	['TypeORM', MultiORMEnum.TypeORM],
	['MikroORM', MultiORMEnum.MikroORM]
] as const;

/** Who sends a request. */
export interface ICaller {
	readonly role?: RolesEnum;
	readonly permissions?: string[];
	readonly tenantId?: ID;
	readonly organizationId?: ID | null;
}

/** The authenticated user the platform's strategies attach to a request, for a member of Acme unless stated. */
export function userOf(caller: ICaller = {}) {
	const { role = RolesEnum.EMPLOYEE, permissions = [], tenantId = ACME.tenantId } = caller;
	const { organizationId = ACME.organizationId } = caller;
	return {
		id: ACME.userId,
		tenantId,
		lastOrganizationId: organizationId,
		roleId: `${role}-id`,
		role: { id: `${role}-id`, name: role, tenantId },
		permissions
	};
}

/** Runs work as the platform does for a request of the caller. */
export function asCaller<R>(caller: ICaller, work: () => Promise<R>): Promise<R> {
	RequestContext.setClsService(ClsServiceManager.getClsService());
	return RequestContext.runWithRequest({ user: userOf(caller), headers: {} } as never, work);
}

/** The scope of Acme, the organization the caller is in unless a spec says otherwise. */
export const ACME_SCOPE: IPerformanceScope = { tenantId: ACME.tenantId, organizationId: ACME.organizationId };

/**
 * The services of the plugin over a SQLite file with the plugin's tables, on one ORM at a time: TypeORM and MikroORM
 * are both open on the file, as they are in the platform.
 */
export class PerformanceServices {
	focusAreas!: FocusAreaService;
	criteria!: RatingCriterionService;
	scales!: RatingScaleService;
	templates!: ReviewTemplateService;
	goals!: GoalPerformanceService;

	private constructor(
		private readonly directory: string,
		readonly dataSource: DataSource,
		readonly orm: MikroORM
	) {}

	static async open(): Promise<PerformanceServices> {
		const directory = mkdtempSync(join(tmpdir(), 'performance-services-'));
		const database = join(directory, 'performance.sqlite3');
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database,
			entities: ENTITIES,
			synchronize: false,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR,
			prepareDatabase: (db) => db.pragma('journal_mode = WAL')
		});
		await dataSource.initialize();
		await createPlatformTables(dataSource);
		await runTableMigrations(dataSource);
		const orm = await MikroORM.init({
			driver: TypeOrmCompatibleBetterSqliteDriver,
			forceUtcTimezone: true,
			dbName: database,
			entities: ENTITIES,
			persistOnCreate: true,
			extensions: [SoftDeleteHandler],
			namingStrategy: EntityCaseNamingStrategy,
			allowGlobalContext: true
		});
		return new PerformanceServices(directory, dataSource, orm);
	}

	/** Builds the services anew on an ORM, over tables without a row. */
	async startOn(orm: MultiORMEnum): Promise<void> {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(orm);
		this.orm.em.clear();
		for (const { name } of [...PERFORMANCE_SETUP_TABLES, ...GOAL_PERFORMANCE_TABLES].reverse()) {
			await this.dataSource.query(`DELETE FROM "${name}"`);
		}
		this.templates = new ReviewTemplateService(this.typeOrm('ReviewTemplate'), this.mikroOrm('ReviewTemplate'));
		this.goals = new GoalPerformanceService(this.typeOrm('GoalPerformance'), this.mikroOrm('GoalPerformance'));
		this.focusAreas = new FocusAreaService(
			this.typeOrm('FocusArea'),
			this.mikroOrm('FocusArea'),
			this.templates,
			this.goals
		);
		this.criteria = new RatingCriterionService(
			this.typeOrm('RatingCriterion'),
			this.mikroOrm('RatingCriterion'),
			this.templates
		);
		this.scales = new RatingScaleService(this.typeOrm('RatingScale'), this.mikroOrm('RatingScale'), this.templates);
	}

	/** The start of an organization's setup, as one API process has it. */
	firstEnable(): PerformanceFirstEnableService {
		return new PerformanceFirstEnableService(this.focusAreas, this.criteria, this.scales, this.templates);
	}

	/** Stores a template of Acme that uses nothing but what the values name. */
	addTemplate(values: Record<string, unknown>): Promise<string> {
		return insertRow(this.dataSource, 'review_template', {
			name: 'Sales review',
			focusAreas: '[]',
			selfCriteria: '[]',
			reviewerCriteria: '[]',
			responseKinds: '["SELF"]',
			...values
		});
	}

	/** The stored row of a table, soft-deleted or not. */
	async stored(table: string, id: string): Promise<Record<string, unknown> | undefined> {
		const [row] = await this.dataSource.query(`SELECT * FROM "${table}" WHERE "id" = ?`, [id]);
		return row;
	}

	async close(): Promise<void> {
		await this.orm.close(true);
		await this.dataSource.destroy();
		rmSync(this.directory, { recursive: true, force: true });
	}

	private typeOrm(entity: string): never {
		const RepositoryClass = PERFORMANCE_REVIEWS_REPOSITORIES.find(
			(candidate) => candidate.name === `TypeOrm${entity}Repository`
		) as unknown as new (repository: Repository<object>) => Repository<object>;
		return new RepositoryClass(this.dataSource.getRepository(entity)) as never;
	}

	private mikroOrm(entity: string): never {
		return this.orm.em.getRepository(entity) as never;
	}
}
