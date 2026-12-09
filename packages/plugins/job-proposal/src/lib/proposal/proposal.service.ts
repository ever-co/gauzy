import { Injectable } from '@nestjs/common';
import { FindManyOptions, Between, Raw, DeepPartial } from 'typeorm';
import * as moment from 'moment';
import {
	BaseEntityEnum,
	ID,
	IPagination,
	IProposalNeighbour,
	IProposalNeighbours,
	IProposalNeighboursFindInput
} from '@gauzy/contracts';
import { isPostgres } from '@gauzy/config';
import {
	FavoriteService,
	LIKE_OPERATOR,
	RequestContext,
	TenantAwareCrudService,
	prepareSQLQuery as p,
	sanitizeRichHtml
} from '@gauzy/core';
import { Proposal } from './proposal.entity';
import { MikroOrmProposalRepository } from './repository/mikro-orm-proposal.repository';
import { TypeOrmProposalRepository } from './repository/type-orm-proposal.repository';

@FavoriteService(BaseEntityEnum.Proposal)
@Injectable()
export class ProposalService extends TenantAwareCrudService<Proposal> {
	constructor(
		readonly typeOrmProposalRepository: TypeOrmProposalRepository,
		readonly mikroOrmProposalRepository: MikroOrmProposalRepository
	) {
		super(typeOrmProposalRepository, mikroOrmProposalRepository);
	}

	/**
	 * Creates (or, via the proposal update command handler, upserts) a proposal, sanitizing the
	 * rich-text `jobPostContent` and `proposalContent` HTML through the shared server-side
	 * allowlist before persisting — both fields are re-rendered with `[innerHTML]` on the
	 * proposal details view (see `sanitizeRichHtml`).
	 *
	 * @param entity - The proposal data to persist.
	 * @returns The persisted proposal.
	 */
	public async create(entity: DeepPartial<Proposal>): Promise<Proposal> {
		if (typeof entity.jobPostContent === 'string') {
			entity.jobPostContent = sanitizeRichHtml(entity.jobPostContent);
		}
		if (typeof entity.proposalContent === 'string') {
			entity.proposalContent = sanitizeRichHtml(entity.proposalContent);
		}
		return await super.create(entity);
	}

	/**
	 * Retrieves a paginated list of proposals based on optional filtering.
	 *
	 * @param filter Optional filtering criteria for retrieving proposals.
	 * @returns A paginated list of proposals.
	 */
	async findAll(filter?: FindManyOptions<Proposal>): Promise<IPagination<Proposal>> {
		return this.pagination(filter);
	}

	/**
	 * Paginates data based on the provided filter options.
	 *
	 * @param {FindManyOptions} filter - The filter options for pagination.
	 * @returns The paginated data.
	 */
	public async pagination(filter: FindManyOptions) {
		// Check if 'where' property exists in the filter
		if (!('where' in filter)) {
			// If 'where' property is missing, return paginated data without any modification
			return super.paginate(filter);
		}

		const { where } = filter;

		if ('valueDate' in where) {
			const { valueDate } = where;
			// If 'valueDate' property exists, extract start and end dates
			const { startDate, endDate } = valueDate;

			// Get the start and end of the current month in UTC format
			const startOfCurrentMonth = moment().startOf('month').utc().format('YYYY-MM-DD HH:mm:ss');
			const endOfCurrentMonth = moment().endOf('month').utc().format('YYYY-MM-DD HH:mm:ss');

			// Update the 'valueDate' property to filter records between the specified dates
			filter['where']['valueDate'] = Between(
				startDate ? moment.utc(startDate).format('YYYY-MM-DD HH:mm:ss') : startOfCurrentMonth,
				endDate ? moment.utc(endDate).format('YYYY-MM-DD HH:mm:ss') : endOfCurrentMonth
			);
		}

		// Check if 'jobPostContent' property exists in the 'where' filter
		if ('jobPostContent' in where) {
			// If 'jobPostContent' property exists, construct a raw SQL query to perform a like search
			filter['where']['jobPostContent'] = Raw((alias) => `${alias} ${LIKE_OPERATOR} :jobPostContent`, {
				jobPostContent: `%${where.jobPostContent}%`
			});
		}

		// Return the paginated data after applying any modifications
		return super.paginate(filter);
	}

	/**
	 * Finds the proposals just before and just after one proposal, in the order the proposals list
	 * uses: `valueDate` newest first, then `createdAt` newest first, then `id` ascending.
	 *
	 * The proposal is read first with the usual scoping (tenant, the caller's organization
	 * boundary, and the caller's own employee when they cannot pick another one). So a proposal of
	 * another tenant, or one the caller cannot open, is not found. The neighbours are then found in
	 * the same list: the proposal's tenant and organization, and one employee when the caller is
	 * limited to their own proposals or `employeeId` names one. If the proposal is not in that
	 * employee's list, it has no neighbours.
	 *
	 * Each side is one query that returns at most one row. It joins the open proposal back in, and
	 * takes the list's tenant and organization from that row. It also compares the dates with the
	 * stored values: PostgreSQL keeps `createdAt` to the microsecond, which a JavaScript `Date`
	 * would cut to the millisecond.
	 *
	 * @param id - The open proposal.
	 * @param options - The employee selected in the header, if any.
	 * @returns The previous and next proposal (`id` and dates), each `null` at the list's ends.
	 * @throws NotFoundException when the caller cannot read the proposal.
	 */
	public async findNeighbours(id: ID, options: IProposalNeighboursFindInput = {}): Promise<IProposalNeighbours> {
		// This read decides only whether the caller may open the proposal. Its scope columns are not
		// used: on MikroORM, `tenantId`, `organizationId` and `employeeId` mirror their relations
		// (`persist: false`), and a read that selects fields leaves them unset. The queries below read
		// them from the proposal's own row instead.
		await this.findOneByIdString(id, { select: { id: true } });

		// A caller who cannot pick another employee only sees their own proposals, whatever they ask for.
		const employeeId = RequestContext.currentEmployeeId() || options.employeeId || null;

		const scope: IProposalNeighbourScope = { id, tenantId: RequestContext.currentTenantId(), employeeId };
		const [previous, next] = await Promise.all([
			this.findNeighbour('previous', scope),
			this.findNeighbour('next', scope)
		]);
		return { previous, next };
	}

	/**
	 * Whether the database puts rows with no `valueDate` first under `ORDER BY "valueDate" DESC`,
	 * the order the list sends with no NULLS clause. PostgreSQL does; SQLite and MySQL sort NULL as
	 * the lowest value, so those rows come last. The neighbour queries follow the same rule.
	 */
	protected nullValueDatesFirst(): boolean {
		return isPostgres();
	}

	/**
	 * Finds the one proposal directly before (`previous`) or after (`next`) the open proposal.
	 *
	 * The open proposal is joined in as `current`, and the rows are kept to its tenant and
	 * organization. With an employee, both it and the rows must be that employee's, so a proposal
	 * outside that employee's list has no neighbours. The WHERE clause keeps the rows on the asked
	 * side of it, and the ORDER BY puts the nearest one first: the list's order for `next`, reversed
	 * for `previous`. Rows with no `valueDate` are grouped by an explicit rank in both clauses, so
	 * their place does not depend on how a database sorts NULL in either direction.
	 *
	 * @param side - Which neighbour to find.
	 * @param scope - The open proposal, the caller's tenant and the employee whose list it is, if any.
	 * @returns That neighbour's id and dates, or `null` when there is none.
	 */
	private async findNeighbour(
		side: 'previous' | 'next',
		{ id, tenantId, employeeId }: IProposalNeighbourScope
	): Promise<IProposalNeighbour | null> {
		const nullsFirst = this.nullValueDatesFirst();
		const previous = side === 'previous';

		// In the list's order, an earlier row has a later date (DESC) or, on equal dates, a lower id (ASC).
		const later = previous ? '>' : '<';
		const lowerId = previous ? '<' : '>';
		const row = (column: string) => `"proposal"."${column}"`;
		const current = (column: string) => `"current"."${column}"`;

		// Rows with no valueDate sit before every dated row (nulls first) or after them (nulls last).
		const acrossTheNullGroup =
			previous === nullsFirst
				? `(${row('valueDate')} IS NULL AND ${current('valueDate')} IS NOT NULL)`
				: `(${row('valueDate')} IS NOT NULL AND ${current('valueDate')} IS NULL)`;
		const sameValueDate = `(${row('valueDate')} = ${current('valueDate')} OR (${row('valueDate')} IS NULL AND ${current('valueDate')} IS NULL))`;
		const onThisSide = [
			`${row('valueDate')} ${later} ${current('valueDate')}`,
			acrossTheNullGroup,
			`(${sameValueDate} AND (${row('createdAt')} ${later} ${current('createdAt')} OR (${row('createdAt')} = ${current('createdAt')} AND ${row('id')} ${lowerId} ${current('id')})))`
		].join(' OR ');

		// Rank 0 sorts first in the list's order: the undated rows when they come first, else the dated ones.
		const nullRank = `CASE WHEN ${row('valueDate')} IS NULL THEN ${nullsFirst ? 0 : 1} ELSE ${nullsFirst ? 1 : 0} END`;
		const ascending = previous ? 'DESC' : 'ASC';
		const descending = previous ? 'ASC' : 'DESC';

		// The open proposal, in the caller's tenant (already checked by the scoped read; restated here).
		const currentRow = tenantId
			? `${current('id')} = :id AND ${current('tenantId')} = :tenantId`
			: `${current('id')} = :id`;
		const query = this.typeOrmRepository
			.createQueryBuilder('proposal')
			.innerJoin(this.typeOrmRepository.metadata.target, 'current', p(currentRow), {
				id,
				...(tenantId ? { tenantId } : {})
			})
			.select(['proposal.id', 'proposal.valueDate', 'proposal.createdAt'])
			.where(p(`${row('tenantId')} = ${current('tenantId')}`))
			.andWhere(p(`${row('organizationId')} = ${current('organizationId')}`));
		if (employeeId) {
			query.andWhere(p(`${row('employeeId')} = :employeeId AND ${current('employeeId')} = :employeeId`), {
				employeeId
			});
		}
		query
			.andWhere(p(`(${onThisSide})`))
			.orderBy(p(nullRank), ascending)
			.addOrderBy(p(row('valueDate')), descending)
			.addOrderBy(p(row('createdAt')), descending)
			.addOrderBy(p(row('id')), ascending)
			.limit(1);

		const neighbour = await query.getOne();
		return neighbour ? { id: neighbour.id, valueDate: neighbour.valueDate, createdAt: neighbour.createdAt } : null;
	}
}

/** The open proposal and the list its neighbours are looked up in. */
interface IProposalNeighbourScope {
	/** The open proposal, which the caller may read. */
	id: ID;
	/** The caller's tenant; `null` without a signed-in caller (the scoped read then had none either). */
	tenantId: ID | null;
	/** The employee whose proposals the list shows, if any. */
	employeeId: ID | null;
}
