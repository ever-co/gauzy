import { Injectable, NotFoundException } from '@nestjs/common';
import { Brackets, IsNull, SaveOptions, SelectQueryBuilder, WhereExpressionBuilder } from 'typeorm';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import { EmailTemplateEnum, ID, IEmailTemplate, IPagination, LanguagesEnum } from '@gauzy/contracts';
import { isEmpty, isNotEmpty, parseToBoolean } from '@gauzy/utils';
import { EmailTemplate } from './email-template.entity';
import {
	andWithinOrganizationBoundary,
	BaseQueryDTO,
	CrudService,
	currentOrganizationBoundary,
	isWithinOrganizationBoundary,
	mikroOrmOrganizationBoundary
} from './../core/crud';
import { IFindManyOptions, IFindOneOptions } from './../core/crud/icrud.service';
import { scopeEmailTemplateWhere } from './email-template.scope';
import { MultiORMEnum } from './../core/utils';
import { RequestContext } from './../core/context';
import { prepareSQLQuery as p } from './../database/database.helper';
import { compileMjml } from './compile-mjml';
import { MikroOrmEmailTemplateRepository } from './repository/mikro-orm-email-template.repository';
import { TypeOrmEmailTemplateRepository } from './repository/type-orm-email-template.repository';
import { assertCallerColumnsAllowed } from '../core/util/caller-restricted-columns.helper';

@Injectable()
export class EmailTemplateService extends CrudService<EmailTemplate> {
	constructor(
		typeOrmEmailTemplateRepository: TypeOrmEmailTemplateRepository,
		mikroOrmEmailTemplateRepository: MikroOrmEmailTemplateRepository
	) {
		super(typeOrmEmailTemplateRepository, mikroOrmEmailTemplateRepository);
	}

	/**
	 * Withdraws a template of the caller's own tenant, recoverably.
	 *
	 * This service is a plain `CrudService`, whose `softRemove` resolves the row by id alone. The REST route passes
	 * the caller's tenant (GHSA-44pv-34gx-q9p4); the GraphQL field did not, and any tenant admin withdrew another
	 * tenant's templates — or the platform's GLOBAL defaults, after which every tenant without its own copy sent its
	 * password-reset, invite and verification e-mails empty (SEC-A-01, SEC-E-02). The scope is applied here, so every
	 * caller is held to it: a global or foreign row is the platform's 404.
	 *
	 * @param id The template id.
	 * @param options Find options the caller stated, if any.
	 * @param saveOptions The save options, on the TypeORM branch.
	 * @returns The withdrawn template.
	 */
	public async softRemove(
		id: ID,
		options?: IFindOneOptions<EmailTemplate>,
		saveOptions?: SaveOptions
	): Promise<EmailTemplate> {
		return super.softRemove(id, this.withCallerTenant(options), saveOptions);
	}

	/**
	 * Restores a withdrawn template of the caller's own tenant. See {@link softRemove}.
	 *
	 * @param id The template id.
	 * @param options Find options the caller stated, if any.
	 * @param saveOptions The save options, on the TypeORM branch.
	 * @returns The restored template.
	 */
	public async softRecover(
		id: ID,
		options?: IFindOneOptions<EmailTemplate>,
		saveOptions?: SaveOptions
	): Promise<EmailTemplate> {
		return super.softRecover(id, this.withCallerTenant(options), saveOptions);
	}

	/**
	 * The caller's find options with the caller's tenant merged in last, so a stated `where` cannot widen it.
	 * Without a tenant in context (a seeder, a job) the options are the caller's own.
	 */
	private withCallerTenant(options?: IFindOneOptions<EmailTemplate>): IFindOneOptions<EmailTemplate> {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			return options;
		}
		const stated = (options && typeof options === 'object' && !Array.isArray(options) ? options : {}) as Record<
			string,
			any
		>;

		return { ...stated, where: { ...(stated['where'] ?? {}), tenantId } } as IFindOneOptions<EmailTemplate>;
	}

	/**
	 * Get Email Templates
	 *
	 * **`withDeleted` is honoured on both ORMs.** This method builds its own reads rather than going
	 * through the CRUD base, so a member of `params` it does not name is dropped — and the flag used to
	 * be one of them, answering the live rows to a caller who asked for the retired ones. On MikroORM
	 * soft delete is a filter, disabled by name for this one read; on TypeORM it is the query builder's
	 * own `deletedAt IS NULL`, lifted with `withDeleted`. Neither touches the tenant and global arms
	 * below, so a retired row of another tenant stays as unreachable as a live one.
	 *
	 * @param params
	 * @returns
	 */
	async findAll(params: BaseQueryDTO<EmailTemplate>): Promise<IPagination<IEmailTemplate>> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(params);
		assertCallerColumnsAllowed(this.typeOrmRepository?.metadata, params);

		// The GraphQL field hands a boolean; the REST list route's pipe does not transform, so its query
		// string arrives as 'true' / 'false', and a truthiness test would read 'false' as true.
		const withDeleted = parseToBoolean(params?.withDeleted);

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const { organizationId: mOrgId, languageCode: mLang } = params.where ?? {};
				const mTenantId = RequestContext.currentTenantId();

				// The caller's tenant is never taken from the client (GHSA-44pv-34gx-q9p4), and the tenant
				// arm exists only when the context HAS a tenant: MikroORM compiles a literal `null` to
				// `IS NULL`, so a `tenantId: null` arm would not match nothing — it would match every
				// NULL-tenant row, organization-scoped ones included. Without a tenant, only the global
				// defaults (`tenantId IS NULL AND organizationId IS NULL`) are readable.
				const mGlobalArm = { organizationId: null, tenantId: null };
				const mTenantArm = {
					tenantId: mTenantId,
					...(isNotEmpty(mOrgId) ? { organizationId: mOrgId } : {}),
					...(isNotEmpty(mLang) ? { languageCode: mLang } : {}),
					...mikroOrmOrganizationBoundary()
				};
				const mWhere = { $or: mTenantId ? [mTenantArm, mGlobalArm] : [mGlobalArm] };

				const [mItems, mTotal] = await this.mikroOrmRepository.findAndCount(mWhere as any, {
					...(params?.relations ? { populate: Object.keys(params.relations) as any[] } : {}),
					...(params?.order ? { orderBy: params.order as any } : {}),
					// Only the soft-delete filter is disabled, by name: the tenant scope is the `$or` above.
					...(withDeleted ? { filters: { [SOFT_DELETABLE_FILTER]: false } } : {})
				});
				return { items: mItems.map((item) => this.serialize(item)), total: mTotal };
			}

			case MultiORMEnum.TypeORM: {
				const query = this.typeOrmRepository.createQueryBuilder('email_template');
				query.setFindOptions({
					select: {
						organization: {
							id: true,
							name: true,
							brandColor: true
						}
					},
					...(params && params.relations
						? {
								relations: params.relations
						  }
						: {}),
					...(params && params.order
						? {
								order: params.order
						  }
						: {}),
					// Lifts only the builder's own `deletedAt IS NULL`; the tenant arms are the `where` below.
					...(withDeleted ? { withDeleted: true } : {})
				});
				query.where((qb: SelectQueryBuilder<EmailTemplate>) => {
					qb.where(
						new Brackets((web: WhereExpressionBuilder) => {
							const { organizationId, languageCode } = params.where ?? {};
							// Always pinned to the caller's tenant. This used to run only when the CLIENT
							// sent `where.tenantId`, so omitting it listed every tenant's templates
							// (GHSA-44pv-34gx-q9p4). A missing context tenant binds NULL and matches nothing.
							web.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), {
								tenantId: RequestContext.currentTenantId() ?? null
							});
							andWithinOrganizationBoundary(web, qb.alias);
							if (isNotEmpty(organizationId)) {
								web.andWhere(p(`"${qb.alias}"."organizationId" = :organizationId`), {
									organizationId
								});
							}
							if (isNotEmpty(languageCode)) {
								web.andWhere(p(`"${qb.alias}"."languageCode" = :languageCode`), {
									languageCode
								});
							}
						})
					);
					qb.orWhere(
						new Brackets((web: WhereExpressionBuilder) => {
							web.andWhere(p(`"${qb.alias}"."organizationId" IS NULL`));
							web.andWhere(p(`"${qb.alias}"."tenantId" IS NULL`));
						})
					);
				});
				const [items, total] = await query.getManyAndCount();
				return { items, total };
			}

			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Finds one template by its id, inside the caller's organization boundary.
	 *
	 * This plain `CrudService` does not add the boundary itself. Every read, update, removal and recovery of one
	 * template goes through here first.
	 *
	 * @param id - The template id.
	 * @param options - Find options.
	 * @returns The template.
	 * @throws NotFoundException when the template belongs to an organization the caller may not reach.
	 */
	public async findOneByIdString(id: ID, options?: IFindOneOptions<EmailTemplate>): Promise<EmailTemplate> {
		const template = await super.findOneByIdString(id, options);
		if (!isWithinOrganizationBoundary(template.organizationId)) {
			throw new NotFoundException('The requested record was not found');
		}
		return template;
	}

	/**
	 * Paginates email templates of the caller's tenant plus the global (NULL-tenant) defaults.
	 *
	 * Inherited `GET /email-template/pagination` used to hand the client `where` straight to
	 * `CrudService.paginate`, which adds no tenant predicate on this plain `CrudService`
	 * (GHSA-44pv-34gx-q9p4).
	 *
	 * @param options - The client pagination options.
	 * @returns The paginated templates.
	 */
	public async paginate(options?: IFindManyOptions<EmailTemplate>): Promise<IPagination<EmailTemplate>> {
		const where = scopeEmailTemplateWhere(
			(options as { where?: unknown } | undefined)?.where,
			RequestContext.currentTenantId(),
			this.ormType,
			currentOrganizationBoundary()
		);
		return await super.paginate({ ...options, where } as IFindManyOptions<EmailTemplate>);
	}

	/**
	 * Insert or update global missing email templates in database.
	 * Production environment not running any seeder to save templates.
	 * If someone looking for templates, we are fetch it from code folders.
	 *
	 * @param languageCode
	 * @param name
	 * @param type
	 * @param organizationId
	 * @param tenantId
	 * @param content
	 * @returns
	 */
	async saveTemplate(
		languageCode: LanguagesEnum,
		name: EmailTemplateEnum,
		type: 'html' | 'subject',
		organizationId: string,
		tenantId: string,
		content: IEmailTemplate
	): Promise<IEmailTemplate> {
		// A missing organization / tenant means the GLOBAL template row (IS NULL) — say so with the
		// explicit operator. This service is a plain CrudService (no tenant scoping), and a literal
		// null used to be dropped from the SQL, so the "global" lookup matched — and then overwrote —
		// another tenant's template of the same name (GHSA-44pv-34gx-q9p4 class).
		let emailTemplate: IEmailTemplate;
		try {
			emailTemplate = await this.findOneByWhereOptions({
				languageCode,
				name: `${name}/${type}`,
				organizationId: isEmpty(organizationId) ? IsNull() : organizationId,
				tenantId: isEmpty(tenantId) ? IsNull() : tenantId
			});
		} catch (error) {
			// Only a miss means "create": the update below used to share this catch, so a failed
			// update inserted a second template with the same name, language, organization and tenant
			if (!(error instanceof NotFoundException)) {
				throw error;
			}
		}

		let entity: IEmailTemplate;
		if (emailTemplate) {
			switch (type) {
				case 'subject':
					entity = {
						...emailTemplate,
						hbs: content.hbs
					};
					break;
				case 'html':
					entity = {
						...emailTemplate,
						mjml: content.mjml,
						hbs: (await compileMjml(content.mjml)).html
					};
					break;
			}
			await super.create({ id: emailTemplate.id, ...entity });
		} else {
			entity = new EmailTemplate({
				organizationId,
				tenantId,
				languageCode
			});
			entity.name = `${name}/${type}`;
			switch (type) {
				case 'subject':
					entity.hbs = content.hbs;
					break;
				case 'html':
					entity.mjml = content.mjml;
					entity.hbs = (await compileMjml(content.mjml)).html;
					break;
			}
			await super.create(entity);
		}
		return entity;
	}
}
