import { Injectable, NotFoundException } from '@nestjs/common';
import { Brackets, FindOptionsWhere, SelectQueryBuilder, WhereExpressionBuilder } from 'typeorm';
import { FilterQuery as MikroFilterQuery } from '@mikro-orm/core';
import { SOFT_DELETABLE_FILTER } from 'mikro-orm-soft-delete';
import * as Handlebars from 'handlebars';
import {
	AccountingTemplateTypeEnum,
	IAccountingTemplate,
	IAccountingTemplateFindInput,
	IAccountingTemplateUpdateInput,
	IPagination,
	LanguagesEnum
} from '@gauzy/contracts';
import { isNotEmpty, parseToBoolean } from '@gauzy/utils';
import { AccountingTemplate } from './accounting-template.entity';
import {
	IAccountingTemplateLookup,
	globalAccountingTemplateMikroWhere,
	globalAccountingTemplateWhere,
	tenantAccountingTemplateWhere
} from './accounting-template.criteria';
import {
	andWithinOrganizationBoundary,
	BaseQueryDTO,
	mikroOrmOrganizationBoundary,
	TenantAwareCrudService
} from './../core/crud';
import { MultiORMEnum } from './../core/utils';
import { RequestContext } from './../core/context';
import { prepareSQLQuery as p } from './../database/database.helper';
import { compileMjml, toTemplateSource } from './../email-template/compile-mjml';
import { renderTemplate } from './../email-template/render-template';
import { TypeOrmAccountingTemplateRepository } from './repository/type-orm-accounting-template.repository';
import { MikroOrmAccountingTemplateRepository } from './repository/mikro-orm-accounting-template.repository';
import { assertCallerColumnsAllowed } from '../core/util/caller-restricted-columns.helper';

@Injectable()
export class AccountingTemplateService extends TenantAwareCrudService<AccountingTemplate> {
	constructor(
		typeOrmAccountingTemplateRepository: TypeOrmAccountingTemplateRepository,
		mikroOrmAccountingTemplateRepository: MikroOrmAccountingTemplateRepository
	) {
		super(typeOrmAccountingTemplateRepository, mikroOrmAccountingTemplateRepository);
	}

	async generatePreview(input) {
		const { organization } = input.request;
		// Coerce first: both the MJML compiler and the Handlebars fallback below must only ever see a
		// string — Handlebars.compile() also accepts a pre-parsed AST object (GHSA-48h9-vwf5-h8m7).
		const data = toTemplateSource(input.request.data);
		let textToHtml = data;
		try {
			const mjmlToHtml = await compileMjml(data);
			textToHtml = mjmlToHtml.errors.length ? data : mjmlToHtml.html;
		} catch (error) {}

		const handlebarsTemplate = Handlebars.compile(textToHtml);

		Handlebars.registerHelper('if_eq', function (a, b, opts) {
			if (a == b) {
				return opts.fn(this);
			} else {
				return opts.inverse(this);
			}
		});

		const html = renderTemplate(handlebarsTemplate, {
			invoiceNumber: '1',
			from: organization,
			to: 'Sample Client',
			invoiceDate: '2021-02-23',
			dueDate: '2021-03-23',
			currency: 'BGN',
			tax: '20',
			tax2: '0',
			discountValue: '0',
			totalValue: '168',
			taxType: 'PERCENT',
			tax2Type: 'FLAT',
			discountType: 'PERCENT',
			hasRemainingAmountInvoiced: true,
			alreadyPaid: '0',
			amountDue: '168',
			invoiceItems: [
				{
					name: 'Item 1',
					description: 'Desc 1',
					quantity: '1',
					price: '10',
					totalValue: '10'
				},
				{
					name: 'Item 2',
					description: 'Desc 2',
					quantity: '2',
					price: '20',
					totalValue: '40'
				},
				{
					name: 'Item 3',
					description: 'Desc 3',
					quantity: '3',
					price: '30',
					totalValue: '90'
				}
			],
			estimateNumber: '1',
			estimateDate: '2021-02-23',
			estimateDueDate: '2021-03-23',
			estimateItems: [
				{
					name: 'Item 1',
					description: 'Desc 1',
					quantity: '1',
					price: '10',
					totalValue: '10'
				},
				{
					name: 'Item 2',
					description: 'Desc 2',
					quantity: '2',
					price: '20',
					totalValue: '40'
				},
				{
					name: 'Item 3',
					description: 'Desc 3',
					quantity: '3',
					price: '30',
					totalValue: '90'
				}
			],
			imgPath: 'assets/images/logos/ever-large.jpg',
			receiptNumber: '1',
			paymentDate: '2021-02-24',
			paymentMethod: 'Bank Transfer',
			receiptItems: [
				{
					name: 'Item 1',
					description: 'Desc 1',
					quantity: '1',
					price: '10',
					totalValue: '10'
				},
				{
					name: 'Item 2',
					description: 'Desc 2',
					quantity: '2',
					price: '20',
					totalValue: '40'
				},
				{
					name: 'Item 3',
					description: 'Desc 3',
					quantity: '3',
					price: '30',
					totalValue: '90'
				}
			],
			subtotal: '140',
			totalPaid: '168'
		});
		return { html };
	}

	/**
	 * Save accounting template to the organization
	 *
	 * @param input
	 * @returns
	 */
	async saveTemplate(input: IAccountingTemplateUpdateInput) {
		const tenantId = RequestContext.currentTenantId();
		// Compile the SUBMITTED mjml: this used to compile the previously stored `record.mjml`, so the
		// saved hbs always lagged one save behind the mjml stored next to it. Compiled OUTSIDE the
		// try/catch below on purpose — that catch means "no template for this organization yet", and
		// mjml throws on markup it cannot parse, so a compile failure must not be read as a missing
		// record and turned into an insert.
		const hbs = (await compileMjml(input.mjml)).html;
		try {
			const record = await this.findOneByWhereOptions({
				languageCode: input.languageCode,
				templateType: input.templateType,
				organizationId: input.organizationId,
				tenantId
			});
			let entity: AccountingTemplate = {
				...record,
				hbs,
				mjml: input.mjml
			};
			return await this.update(record.id, entity);
		} catch (error) {
			const entity = new AccountingTemplate();
			entity.languageCode = input.languageCode;
			entity.templateType = input.templateType;
			entity.name = input.templateType;
			entity.mjml = input.mjml;
			entity.hbs = hbs;
			entity.organizationId = input.organizationId;
			entity.tenantId = tenantId;
			return await this.create(entity);
		}
	}

	/**
	 * GET single accounting template by conditions
	 *
	 * @param options
	 * @param themeLanguage
	 * @returns
	 */
	async getAccountTemplate(options: IAccountingTemplateFindInput, themeLanguage: LanguagesEnum) {
		const tenantId = RequestContext.currentTenantId();
		const {
			templateType = AccountingTemplateTypeEnum.INVOICE,
			organizationId,
			languageCode = themeLanguage
		} = options;
		// Try each fallback in order:
		//   requested language, this tenant  ->  requested language, GLOBAL
		//   English, this tenant             ->  English, GLOBAL
		// A "global" template is the seeded row with tenantId IS NULL AND organizationId IS NULL. It is
		// looked up with explicit NULL criteria on the raw repository (bypassing TenantAwareCrudService,
		// which would pin the caller's tenant) — never with a literal `null`, which TypeORM used to drop
		// from the SQL and thereby match another tenant's template (GHSA-44pv-34gx-q9p4).
		const fallbacks: Array<{ languageCode: string; global: boolean }> = [
			{ languageCode, global: false },
			{ languageCode, global: true },
			{ languageCode: LanguagesEnum.ENGLISH, global: false },
			{ languageCode: LanguagesEnum.ENGLISH, global: true }
		];

		for (const fallback of fallbacks) {
			try {
				let record: IAccountingTemplate | null;
				if (fallback.global) {
					record = await this.findGlobalTemplate({ languageCode: fallback.languageCode, templateType });
				} else {
					record = await this.findOneByWhereOptions(
						tenantAccountingTemplateWhere({
							languageCode: fallback.languageCode,
							templateType,
							tenantId,
							organizationId
						}) as FindOptionsWhere<AccountingTemplate>
					);
				}
				if (record) return record;
			} catch (error) {
				// continue to next fallback
			}
		}

		return null;
	}

	/**
	 * Finds the GLOBAL (tenant-less, organization-less) template for a language/type pair.
	 *
	 * Runs on the raw repositories on purpose: TenantAwareCrudService would scope the lookup to the
	 * caller's tenant, and the global row has no tenant. Both ORM branches pin `tenantId` AND
	 * `organizationId` to `IS NULL` — see accounting-template.criteria.ts.
	 *
	 * @param lookup - The language code and template type to look up.
	 * @returns The global template, or null when none is seeded for that pair.
	 */
	private async findGlobalTemplate(lookup: IAccountingTemplateLookup): Promise<IAccountingTemplate | null> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const record = await this.mikroOrmRepository.findOne(
					globalAccountingTemplateMikroWhere(lookup) as MikroFilterQuery<AccountingTemplate>
				);
				return record ? this.serialize(record) : null;
			}
			case MultiORMEnum.TypeORM:
			default:
				return await this.typeOrmRepository.findOneBy(
					globalAccountingTemplateWhere(lookup) as FindOptionsWhere<AccountingTemplate>
				);
		}
	}

	/**
	 * Get Accounting Templates using pagination params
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
	async findAll(params: BaseQueryDTO<AccountingTemplate>): Promise<IPagination<IAccountingTemplate>> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(params);
		assertCallerColumnsAllowed(this.typeOrmRepository?.metadata, params);

		// The GraphQL field hands a boolean; the REST list route's pipe does not transform, so its query
		// string arrives as 'true' / 'false', and a truthiness test would read 'false' as true.
		const withDeleted = parseToBoolean(params?.withDeleted);

		// The REST list route needs no `where`: a read without one answers every template the caller may see.
		const where: FindOptionsWhere<AccountingTemplate> = params?.where ?? {};

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				const { organizationId: mOrgId, languageCode: mLangCode } = where;
				const mTenantId = RequestContext.currentTenantId();

				// Build OR conditions for MikroORM
				const mWhere: MikroFilterQuery<AccountingTemplate> = {
					$or: [
						{
							...(isNotEmpty(mOrgId) ? { organizationId: mOrgId } : {}),
							...(isNotEmpty(mLangCode) ? { languageCode: mLangCode } : {}),
							tenantId: mTenantId,
							...mikroOrmOrganizationBoundary()
						},
						{
							...(isNotEmpty(mLangCode) ? { languageCode: mLangCode } : {}),
							organizationId: null,
							tenantId: null
						}
					]
				} as any;

				const [mItems, mTotal] = await this.mikroOrmRepository.findAndCount(mWhere, {
					...(params?.relations ? { populate: Object.keys(params.relations) as any[] } : {}),
					...(params?.order ? { orderBy: params.order as any } : {}),
					// Only the soft-delete filter is disabled, by name: the tenant scope is the `$or` above.
					...(withDeleted ? { filters: { [SOFT_DELETABLE_FILTER]: false } } : {})
				});
				return { items: mItems.map((item) => this.serialize(item)), total: mTotal };

			case MultiORMEnum.TypeORM:
				const query = this.typeOrmRepository.createQueryBuilder('accounting_template');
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
				query.where((qb: SelectQueryBuilder<AccountingTemplate>) => {
					qb.andWhere(
						new Brackets((bck: WhereExpressionBuilder) => {
							const { organizationId, languageCode } = where;
							if (isNotEmpty(organizationId)) {
								bck.andWhere(p(`"${qb.alias}"."organizationId" = :organizationId`), {
									organizationId
								});
							}
							if (isNotEmpty(languageCode)) {
								bck.andWhere(p(`"${qb.alias}"."languageCode" = :languageCode`), {
									languageCode
								});
							}
							bck.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), {
								tenantId: RequestContext.currentTenantId()
							});
							andWithinOrganizationBoundary(bck, qb.alias);
						})
					);
					qb.orWhere(
						new Brackets((bck: WhereExpressionBuilder) => {
							const { languageCode } = where;
							if (isNotEmpty(languageCode)) {
								bck.andWhere(p(`"${qb.alias}"."languageCode" = :languageCode`), { languageCode });
							}
							bck.andWhere(p(`"${qb.alias}"."organizationId" IS NULL`));
							bck.andWhere(p(`"${qb.alias}"."tenantId" IS NULL`));
						})
					);
				});
				const [items, total] = await query.getManyAndCount();
				return { items, total };

			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}

	/**
	 * Finds a single accounting template by its ID while considering tenant
	 * and organization scope. If no specific tenant or organization is set,
	 * it retrieves global templates.
	 *
	 * @param id - The ID of the accounting template to retrieve.
	 * @returns The matching accounting template or null if not found.
	 */
	async findOneByIdString(id: string): Promise<AccountingTemplate> {
		const tenantId = RequestContext.currentTenantId();

		switch (this.ormType) {
			case MultiORMEnum.MikroORM:
				const mRecord = await this.mikroOrmRepository.findOne({
					$or: [
						{ id, tenantId },
						{ id, tenantId: null }
					]
				} as any);
				if (!mRecord) {
					throw new NotFoundException(`The requested record was not found`);
				}
				return this.serialize(mRecord);

			case MultiORMEnum.TypeORM:
				const query = this.typeOrmRepository.createQueryBuilder('template');

				query.where((qb: SelectQueryBuilder<AccountingTemplate>) => {
					qb.andWhere(
						new Brackets((bck: WhereExpressionBuilder) => {
							bck.andWhere(p(`"${qb.alias}"."id" = :id`), { id });
							bck.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), { tenantId });
						})
					);

					qb.orWhere(
						new Brackets((bck: WhereExpressionBuilder) => {
							bck.andWhere(p(`"${qb.alias}"."id" = :id`), { id });
							bck.andWhere(p(`"${qb.alias}"."tenantId" IS NULL`));
						})
					);
				});

				return await query.getOne();

			default:
				throw new Error(`Not implemented for ${this.ormType}`);
		}
	}
}
