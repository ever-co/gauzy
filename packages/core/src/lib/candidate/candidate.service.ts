import { BadRequestException, Injectable } from '@nestjs/common';
import { SelectQueryBuilder, Brackets, WhereExpressionBuilder } from 'typeorm';
import { ICandidateCreateInput, BaseEntityEnum } from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { Candidate } from './candidate.entity';
import {
	andWithinOrganizationBoundary,
	mikroOrmOrganizationBoundary,
	TenantAwareCrudService
} from './../core/crud';
import {
	flatten,
	mikroOrmContains,
	MultiORMEnum,
	parseFindOptionsRelations,
	parseSortOrder,
	splitKeywords
} from './../core/utils';
import { RequestContext } from './../core/context';
import { prepareSQLQuery as p } from './../database/database.helper';
import { TypeOrmCandidateRepository } from './repository/type-orm-candidate.repository';
import { MikroOrmCandidateRepository } from './repository/mikro-orm-candidate.repository';
import { FavoriteService } from '../core/decorators';

/**
 * Columns the candidates table can be sorted by. Any other `order` key from the query string is ignored.
 */
const SORTABLE_COLUMNS = ['appliedDate', 'hiredDate', 'rejectDate', 'status'] as const;

@FavoriteService(BaseEntityEnum.Candidate)
@Injectable()
export class CandidateService extends TenantAwareCrudService<Candidate> {
	constructor(
		readonly typeOrmCandidateRepository: TypeOrmCandidateRepository,
		readonly mikroOrmCandidateRepository: MikroOrmCandidateRepository
	) {
		super(typeOrmCandidateRepository, mikroOrmCandidateRepository);
	}

	/**
	 *
	 * @param input
	 * @returns
	 */
	async createBulk(input: ICandidateCreateInput[]) {
		return Promise.all(
			input.map((candidate) => {
				candidate.user.tenant = {
					id: candidate.organization.tenantId
				};
				return this.create(candidate);
			})
		);
	}

	/**
	 * Candidate Custom Pagination
	 *
	 * @param options
	 * @returns
	 */
	public async pagination(options: any) {
		// This method builds its own query instead of going through the CRUD read methods, so the
		// sink-level check in `CrudService` never runs for it. Assert the sensitive-relation table
		// here too: every tenant-scoped entity exposes an `organization` relation, so a client-supplied
		// `relations` reaches the protected rows from any entity, not only from the ones whose
		// controller mounts `SensitiveRelationsInterceptor`.
		this.assertRelationsPermitted(options);

		try {
			switch (this.ormType) {
				case MultiORMEnum.MikroORM: {
					const tenantId = RequestContext.currentTenantId();
					const mikroWhere: any = { tenantId, ...mikroOrmOrganizationBoundary() };

					if (isNotEmpty(options?.where)) {
						const { where } = options;
						if (isNotEmpty(where.organizationId)) {
							mikroWhere.organizationId = where.organizationId;
						}
						if (isNotEmpty(where.isArchived) && isNotEmpty(Boolean(JSON.parse(where.isArchived)))) {
							mikroWhere.isArchived = false;
						}
						if (isNotEmpty(where.tags)) {
							mikroWhere.tags = { id: { $in: where.tags } };
						}
						if (isNotEmpty(where.user)) {
							const userFilter: any[] = [];
							if (isNotEmpty(where.user.name)) {
								const keywords: string[] = splitKeywords(where.user.name);
								for (const keyword of keywords) {
									userFilter.push(
										{ user: { firstName: mikroOrmContains(keyword) } },
										{ user: { lastName: mikroOrmContains(keyword) } }
									);
								}
							}
							if (isNotEmpty(where.user.email)) {
								userFilter.push({ user: { email: mikroOrmContains(where.user.email) } });
							}
							if (userFilter.length > 0) {
								mikroWhere.$or = userFilter;
							}
						}
					}

					const [items, total] = await this.mikroOrmRepository.findAndCount(mikroWhere, {
						...(options?.relations ? { populate: flatten(options.relations) as any[] } : {}),
						orderBy: parseSortOrder(options?.order, SORTABLE_COLUMNS),
						offset: options?.skip ? (options.take || 10) * (options.skip - 1) : 0,
						limit: options?.take || 10
					});
					return { items: items.map((e) => this.serialize(e)), total };
				}
				case MultiORMEnum.TypeORM:
				default: {
					const query = this.typeOrmRepository.createQueryBuilder('candidate');
					query.setFindOptions({
						skip: options && options.skip ? options.take * (options.skip - 1) : 0,
						take: options && options.take ? options.take : 10,
						order: parseSortOrder(options?.order, SORTABLE_COLUMNS),
						...(options && options.relations
							? {
									relations: parseFindOptionsRelations(options.relations)
							  }
							: {})
					});
					/**
					 * The `join` find-option was removed in TypeORM v1 (passing it throws, which surfaced as a
					 * blanket 400 for every paginated request). Declare the aliases the raw predicates below
					 * rely on explicitly instead.
					 */
					query.leftJoin(`${query.alias}.user`, 'user');
					// The tags filter below reads `"tags"."id"`: without this join it failed with a missing-table error
					query.leftJoin(`${query.alias}.tags`, 'tags');
					query.where((qb: SelectQueryBuilder<Candidate>) => {
						qb.andWhere(
							new Brackets((web: WhereExpressionBuilder) => {
								web.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), {
									tenantId: RequestContext.currentTenantId()
								});
								andWithinOrganizationBoundary(web, qb.alias);
								if (isNotEmpty(options.where)) {
									const { where } = options;
									if (isNotEmpty(where.organizationId)) {
										const { organizationId } = where;
										web.andWhere(p(`"${qb.alias}"."organizationId" = :organizationId`), {
											organizationId
										});
									}
								}
							})
						);
						if (isNotEmpty(options.where)) {
							const { where } = options;
							qb.andWhere(
								new Brackets((web: WhereExpressionBuilder) => {
									if (
										isNotEmpty(where.isArchived) &&
										isNotEmpty(Boolean(JSON.parse(where.isArchived)))
									) {
										web.andWhere(p(`"${qb.alias}"."isArchived" = :isArchived`), {
											isArchived: false
										});
									}
								})
							);
							qb.andWhere(
								new Brackets((web: WhereExpressionBuilder) => {
									if (isNotEmpty(where.tags)) {
										const { tags } = where;
										web.andWhere(p(`"tags"."id" IN (:...tags)`), { tags });
									}
								})
							);
							qb.andWhere(
								new Brackets((web: WhereExpressionBuilder) => {
									if (isNotEmpty(where.user)) {
										if (isNotEmpty(where.user.name)) {
											const keywords: string[] = splitKeywords(where.user.name);
											keywords.forEach((keyword: string, index: number) => {
												web.orWhere(
													p(`LOWER("user"."firstName") like LOWER(:keyword_${index})`),
													{
														[`keyword_${index}`]: `%${keyword}%`
													}
												);
												web.orWhere(
													p(`LOWER("user"."lastName") like LOWER(:${index}_keyword)`),
													{
														[`${index}_keyword`]: `%${keyword}%`
													}
												);
											});
										}
										if (isNotEmpty(where.user.email)) {
											const { email } = where.user;
											web.orWhere(p(`LOWER("user"."email") like LOWER(:email)`), {
												email: `%${email}%`
											});
										}
									}
								})
							);
						}
					});
					const [items, total] = await query.getManyAndCount();
					return { items, total };
				}
			}
		} catch (error) {
			// Preserve the underlying reason, otherwise the client only ever sees `400 {}`.
			throw new BadRequestException(error?.message ?? error);
		}
	}
}
