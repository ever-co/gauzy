import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { FindOptionsSelect } from 'typeorm';
import { environment as env } from '@gauzy/config';
import { ID, IPagination } from '@gauzy/contracts';
import { CrudService } from '../core/crud';
import { IFindManyOptions } from '../core/crud/icrud.service';
import { statedRowOffset } from '../core/crud/find-window.helper';
import { MultiORMEnum, parseFindOptionsRelations, parseFindOptionsSelect } from '../core/utils';
import { ReportCategory } from './report-category.entity';
import { TypeOrmReportCategoryRepository } from './repository/type-orm-report-category.repository';
import { MikroOrmReportCategoryRepository } from './repository/mikro-orm-report-category.repository';
import { assertInsideCatalogue, CATEGORY_CATALOGUE_RELATIONS, relationsInsideCatalogue } from './report-catalogue-scope';
import {
	listCategoriesThrough,
	ReportFeatureFilter,
	withFilterColumns,
	withoutColumnsLeftOut
} from './report-feature-filter';

/** The members a caller may state when it files or edits a category of the report catalogue. */
export interface IReportCategoryInput {
	name?: string;
	iconClass?: string;
}

/**
 * The rows of one page: `skip` is a row offset and a `take` of zero is an empty page, as the base read reads them.
 * Either may still be the string a query string carried, which the base read also reads as the number it spells.
 */
function pageOf<T>(rows: T[], skip?: unknown, take?: unknown): T[] {
	const start = statedRowOffset({ skip }) ?? 0;
	if (take === undefined || take === null) {
		return rows.slice(start);
	}
	const count = Number(take);
	return rows.slice(start, start + count);
}

/** The longest text any member of a catalogue row may hold: the columns are plain `varchar`s. */
export const REPORT_CATALOGUE_TEXT_MAX = 255;


/**
 * Refuses report-catalogue authoring unless the deployment enabled it.
 *
 * `report` and `report_category` carry no tenant, so a row written here appears in every tenant's report menu.
 * `SUPER_ADMIN` is a per-tenant role — anyone who signs up is one for their own tenant — so on a shared
 * (SaaS) deployment the role alone would let any tenant owner edit the catalogue every tenant sees. Authoring
 * is therefore off unless `REPORT_CATALOGUE_AUTHORING_ENABLED=true`, which a single-organisation deployment sets.
 *
 * @throws ForbiddenException when authoring is not enabled on this deployment.
 */
export function assertReportCatalogueAuthoringEnabled(): void {
	if (!env.reportCatalogueAuthoring) {
		throw new ForbiddenException(
			'Report catalogue authoring is disabled on this deployment (REPORT_CATALOGUE_AUTHORING_ENABLED).'
		);
	}
}

@Injectable()
export class ReportCategoryService extends CrudService<ReportCategory> {
	constructor(
		typeOrmReportCategoryRepository: TypeOrmReportCategoryRepository,
		mikroOrmReportCategoryRepository: MikroOrmReportCategoryRepository,
		private readonly reportFeatureFilter?: ReportFeatureFilter
	) {
		super(typeOrmReportCategoryRepository, mikroOrmReportCategoryRepository);
	}

	/**
	 * Lists the catalogue's categories, leaving out those whose feature is off for the caller's tenant. The page
	 * (`skip`, `take`) is cut after the filter, so a hidden category never leaves a page short, and the total counts
	 * the listed categories. The catalogue holds a handful of categories, which this reads whole. A `select` that names
	 * columns is read with the columns the filter judges by as well, and the rows then answer only the named ones.
	 * The read stays inside the catalogue: only reports are loaded with a category, and no other relation filters or
	 * sorts it.
	 *
	 * @param options The read, as the base class takes it.
	 * @returns The listed categories.
	 * @throws ForbiddenException when `where`, `order` or `select` reaches out of the catalogue.
	 */
	public async findAll(options?: IFindManyOptions<ReportCategory>): Promise<IPagination<ReportCategory>> {
		const { skip, take, relations, ...criteria } = (options ?? {}) as IFindManyOptions<ReportCategory> & {
			skip?: number;
			take?: number;
			select?: string[] | FindOptionsSelect<unknown>;
			where?: unknown;
			order?: unknown;
			relations?: unknown;
		};
		assertInsideCatalogue(criteria.where);
		assertInsideCatalogue(criteria.order);
		// MikroORM loads the relations a `select` names.
		assertInsideCatalogue(parseFindOptionsSelect(criteria.select));
		const loaded = relationsInsideCatalogue(relations, CATEGORY_CATALOGUE_RELATIONS);
		const unpaged = loaded.length > 0 ? { ...criteria, relations: parseFindOptionsRelations(loaded) } : criteria;
		// MikroORM reads the primary key whatever a select names, so its rows keep their `id` as they always did.
		const alwaysRead = this.ormType === MultiORMEnum.MikroORM ? ['id'] : [];
		const { select, leftOut } = withFilterColumns(unpaged.select, alwaysRead);
		const read = select === undefined ? unpaged : { ...unpaged, select };
		const all = await super.findAll(read as IFindManyOptions<ReportCategory>);
		const listed = await listCategoriesThrough(this.reportFeatureFilter, all.items);
		return { items: withoutColumnsLeftOut(pageOf(listed, skip, take), leftOut), total: listed.length };
	}

	/**
	 * Files one heading of the platform-wide report catalogue.
	 *
	 * The catalogue has no tenant: the row is offered to every tenant, which is why both routes that reach
	 * this are gated to `SUPER_ADMIN`. The members are checked here rather than by a DTO alone, because the
	 * GraphQL input reaches this method without one.
	 *
	 * @param input The name, and optionally the icon.
	 * @returns The category.
	 */
	async createCategory(input: IReportCategoryInput): Promise<ReportCategory> {
		assertReportCatalogueAuthoringEnabled();
		const name = this.requiredText(input?.name, 'name');

		return await this.create({ name, iconClass: this.optionalText(input?.iconClass, 'iconClass') });
	}

	/**
	 * Edits one heading of the catalogue. A member left out is left as it is.
	 *
	 * @param id The category.
	 * @param input The members to change.
	 * @returns The category as it now stands.
	 * @throws NotFoundException when there is no such category.
	 */
	async updateCategory(id: ID, input: IReportCategoryInput): Promise<ReportCategory> {
		assertReportCatalogueAuthoringEnabled();
		await this.findOneByIdString(id);

		const changes: Partial<ReportCategory> = {};

		if (input?.name !== undefined) {
			changes.name = this.requiredText(input.name, 'name');
		}

		if (input?.iconClass !== undefined) {
			changes.iconClass = this.optionalText(input.iconClass, 'iconClass');
		}

		if (Object.keys(changes).length > 0) {
			await this.update(id, changes);
		}

		return await this.findOneByIdString(id);
	}

	/**
	 * Withdraws one heading of the catalogue — a soft delete, so the row can be recovered and the seeded
	 * reports that were filed under it never lose their category.
	 *
	 * A category that still files a live report is refused rather than withdrawn: withdrawing it would leave
	 * every organization's report list with entries whose heading has gone. Move or withdraw the reports
	 * first.
	 *
	 * @param id The category.
	 * @returns `true` when the category was withdrawn, `false` when there was no such live category.
	 * @throws ConflictException when a live report is still filed under it.
	 */
	async withdrawCategory(id: ID): Promise<boolean> {
		assertReportCatalogueAuthoringEnabled();
		let category: ReportCategory;

		try {
			category = await this.findOneByIdString(id, { relations: { reports: true } });
		} catch (error) {
			if (error instanceof NotFoundException) {
				return false;
			}

			throw error;
		}

		const reports = category.reports ?? [];

		if (reports.length > 0) {
			throw new ConflictException(
				`REPORT_CATEGORY_IN_USE: ${reports.length} report(s) are still filed under this category.`
			);
		}

		await this.softRemove(id);

		return true;
	}

	/** A member that must be stated: trimmed, non-empty, within the column's length. */
	private requiredText(value: unknown, member: string): string {
		const text = typeof value === 'string' ? value.trim() : '';

		if (!text || text.length > REPORT_CATALOGUE_TEXT_MAX) {
			throw new BadRequestException(`${member} must be 1 to ${REPORT_CATALOGUE_TEXT_MAX} characters.`);
		}

		return text;
	}

	/** A member that may be absent: when stated, a string within the column's length. */
	private optionalText(value: unknown, member: string): string | undefined {
		if (value === undefined || value === null) {
			return undefined;
		}

		if (typeof value !== 'string' || value.length > REPORT_CATALOGUE_TEXT_MAX) {
			throw new BadRequestException(`${member} must be at most ${REPORT_CATALOGUE_TEXT_MAX} characters.`);
		}

		return value;
	}
}
