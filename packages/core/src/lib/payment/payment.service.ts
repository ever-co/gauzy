import { Injectable, NotFoundException } from '@nestjs/common';
import { Between, In, Brackets, WhereExpressionBuilder, Raw, SelectQueryBuilder } from 'typeorm';
import { chain } from 'underscore';
import * as moment from 'moment';
import {
	BaseEntityEnum,
	ID,
	IDateRangePicker,
	IGetPaymentInput,
	IInvoice,
	IPagination,
	IPayment,
	LanguagesEnum,
	PaymentStats
} from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { Payment } from './payment.entity';
import { BaseQueryDTO, TenantAwareCrudService } from './../core/crud';
import { RequestContext } from '../core/context';
import { LIKE_OPERATOR } from '../core/util';
import { getDateRangeFormat, getDaysBetweenDates, MultiORMEnum, resolveTimeZone } from '../core/utils';
import { EmailService } from './../email-send/email.service';
import { assertCurrentUserBelongsToOrganization, isSent } from './../user-organization/assert-organization-membership';
import { prepareSQLQuery as p } from './../database/database.helper';
import { MikroOrmPaymentRepository } from './repository/mikro-orm-payment.repository';
import { TypeOrmPaymentRepository } from './repository/type-orm-payment.repository';
import { FavoriteService } from '../core/decorators';

@FavoriteService(BaseEntityEnum.Payment)
@Injectable()
export class PaymentService extends TenantAwareCrudService<Payment> {
	constructor(
		readonly typeOrmPaymentRepository: TypeOrmPaymentRepository,
		readonly mikroOrmPaymentRepository: MikroOrmPaymentRepository,
		private readonly emailService: EmailService
	) {
		super(typeOrmPaymentRepository, mikroOrmPaymentRepository);
	}

	/**
	 * Retrieves the count and total amount of payments where `isProcessed` is true.
	 *
	 * @returns {Promise<PaymentStats>} An object containing the count of payments and the total amount.
	 */
	async getPaymentStats(): Promise<PaymentStats> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const knex = this.mikroOrmRepository.getEntityManager().getKnex();
				// Raw knex bypasses the soft-delete filter that TypeORM's query builder applies
				const result = await knex('payment')
					.whereNull('deletedAt')
					.count('id as count')
					.sum('amount as amount')
					.first();
				return {
					count: parseInt(result?.count ?? '0', 10),
					amount: parseFloat(result?.amount ?? '0') || 0
				};
			}
			case MultiORMEnum.TypeORM:
			default: {
				const result = await this.typeOrmPaymentRepository
					.createQueryBuilder('payment')
					.select('COUNT(payment.id)', 'count')
					.addSelect('SUM(payment.amount)', 'amount')
					.getRawOne();

				return {
					count: parseInt(result.count, 10),
					amount: parseFloat(result.amount) || 0
				};
			}
		}
	}

	/**
	 * Retrieves payments based on the provided request parameters.
	 *
	 * @param request - Request parameters for filtering payments.
	 * @returns A Promise that resolves to an array of payments.
	 */
	async getPayments(request: IGetPaymentInput) {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const tenantId = RequestContext.currentTenantId();
				const { organizationId, startDate, endDate } = request;
				let { projectIds = [], contactIds = [] } = request;
				const { start, end } = getDateRangeFormat(
					moment.utc(startDate || moment().startOf('week')),
					moment.utc(endDate || moment().endOf('week'))
				);

				const where: any = {
					tenantId,
					organizationId,
					paymentDate: { $gte: start, $lte: end }
				};
				if (isNotEmpty(projectIds)) where.projectId = { $in: projectIds };
				if (isNotEmpty(contactIds)) where.organizationContactId = { $in: contactIds };

				const items = await this.mikroOrmRepository.find(where, {
					populate: ['project', 'organizationContact'] as any[],
					orderBy: { paymentDate: 'ASC' as any },
					...(request && request.limit > 0
						? { limit: request.limit, offset: (request.page || 0) * request.limit }
						: {})
				});
				return items.map((e) => this.serialize(e));
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the Payment entity
				const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

				// Set up the find options for the query.
				// typeorm-v1: the legacy `join` find-option was removed. The `project` relation is
				// already left-joined and selected below via `relations` + nested `select`, so the
				// explicit `leftJoin` is redundant (the where/order filters use the `payment` columns
				// directly, not the joined `project` alias).
				query.setFindOptions({
					...(request && request.limit > 0
						? {
								take: request.limit,
								skip: (request.page || 0) * request.limit
							}
						: {}),
					select: {
						project: {
							id: true,
							name: true,
							imageUrl: true,
							membersCount: true
						},
						organizationContact: {
							id: true,
							name: true,
							imageUrl: true
						}
					},
					relations: {
						project: true,
						organizationContact: true
					},
					order: {
						paymentDate: 'ASC'
					}
				});

				// Set up the where clause using the provided filter function
				query.where((qb: SelectQueryBuilder<Payment>) => {
					this.getFilterQuery(qb, request);
				});

				// Set up the where clause using the provided filter function
				return await query.getMany();
			}
		}
	}

	/**
	 * Retrieves daily payment report charts based on the provided request parameters.
	 *
	 * @param request - Request parameters for filtering data.
	 * @returns A Promise that resolves to an array of daily payment report charts.
	 */
	async getDailyReportCharts(request: IGetPaymentInput) {
		let payments: IPayment[];

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const tenantId = RequestContext.currentTenantId();
				const { organizationId, startDate, endDate } = request;
				let { projectIds = [], contactIds = [] } = request;
				const { start, end } = getDateRangeFormat(
					moment.utc(startDate || moment().startOf('week')),
					moment.utc(endDate || moment().endOf('week'))
				);

				const where: any = {
					tenantId,
					organizationId,
					paymentDate: { $gte: start, $lte: end }
				};
				if (isNotEmpty(projectIds)) where.projectId = { $in: projectIds };
				if (isNotEmpty(contactIds)) where.organizationContactId = { $in: contactIds };

				const items = await this.mikroOrmRepository.find(where, {
					orderBy: { paymentDate: 'ASC' as any },
					...(request.limit > 0 ? { limit: request.limit, offset: (request.page || 0) * request.limit } : {})
				});
				payments = items.map((e) => this.serialize(e));
				break;
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the Payment entity
				const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

				// Set up the find options for the query
				query.setFindOptions({
					...(request.limit > 0
						? {
								take: request.limit,
								skip: (request.page || 0) * request.limit
							}
						: {}),
					order: {
						// Order results by the 'startedAt' field in ascending order
						paymentDate: 'ASC'
					}
				});

				// Set up the where clause using the provided filter function
				query.where((qb: SelectQueryBuilder<Payment>) => {
					this.getFilterQuery(qb, request);
				});

				// Set up the where clause using the provided filter function
				payments = await query.getMany();
				break;
			}
		}

		// Gets an array of days between the given start date, end date and timezone.
		const { startDate, endDate } = request;
		// A request without a time zone would make the grouping below format an undefined moment
		const timeZone = resolveTimeZone(request.timeZone);
		const days: Array<string> = getDaysBetweenDates(startDate, endDate, timeZone);

		// Group payments by date and calculate sum
		const byDate = chain(payments)
			.groupBy((payment: IPayment) => moment.utc(payment.paymentDate).tz(timeZone).format('YYYY-MM-DD'))
			.mapObject((payments: Payment[], date) => {
				const sum = payments.reduce((iteratee: any, payment: any) => {
					return iteratee + parseFloat(payment.amount);
				}, 0);
				return {
					date,
					value: {
						// To the cent: one decimal place dropped (or rounded away) the cents of every day's total.
						payment: sum.toFixed(2)
					}
				};
			})
			.value();
		// Map dates to the required format
		const dates = days.map((date) => byDate[date] || { date, value: { payment: 0 } });
		return dates;
	}

	/**
	 *
	 * @param query
	 * @param request
	 * @returns
	 */
	private getFilterQuery(query: SelectQueryBuilder<Payment>, request: IGetPaymentInput) {
		const tenantId = RequestContext.currentTenantId();
		const { organizationId, startDate, endDate } = request;
		let { projectIds = [], contactIds = [] } = request;

		// Calculate start and end dates using a utility function
		const { start, end } = getDateRangeFormat(
			moment.utc(startDate || moment().startOf('week')),
			moment.utc(endDate || moment().endOf('week'))
		);

		query.andWhere(
			new Brackets((qb: WhereExpressionBuilder) => {
				qb.where({
					paymentDate: Between(start, end)
				});
			})
		);
		query.andWhere(
			new Brackets((qb: WhereExpressionBuilder) => {
				qb.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId });
				qb.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId });
			})
		);
		query.andWhere(
			new Brackets((qb: WhereExpressionBuilder) => {
				if (isNotEmpty(projectIds)) {
					qb.andWhere(p(`"${query.alias}"."projectId" IN (:...projectIds)`), {
						projectIds
					});
				}
				if (isNotEmpty(contactIds)) {
					qb.andWhere(p(`"${query.alias}"."organizationContactId" IN (:...contactIds)`), {
						contactIds
					});
				}
			})
		);
		return query;
	}

	/**
	 * Emails the receipt of a payment to the client its invoice was made to.
	 *
	 * The two objects name the payment. What the receipt states and who receives it are read from the stored payment
	 * and its invoice, because the message goes out in the organization's name.
	 *
	 * @param languageCode The language of the message.
	 * @param invoice The invoice the payment settles, with the organization it is from.
	 * @param payment The payment, by its id, or by its amount and currency beside the invoice's number.
	 * @param origin The origin the message's link is built from.
	 * @returns `true` once the message was handed to the mailer, `false` when it could not be sent.
	 * @throws NotFoundException when the organization holds no such payment.
	 */
	async sendReceipt(
		languageCode: LanguagesEnum,
		invoice: IInvoice,
		payment: IPayment,
		origin: string
	): Promise<boolean> {
		// The receipt is sent through the organization's mail settings and filed in the email history under the
		// organization the caller states, with that organization's `tenantId` as stated: a caller could file a
		// rendered receipt into another tenant's email history, under an organization it does not belong to. The
		// organization has to be one of the caller's, and the receipt is filed under the caller's own tenant.
		await assertCurrentUserBelongsToOrganization(
			this.typeOrmPaymentRepository.manager,
			invoice.fromOrganization?.id
		);
		const stored = await this.findPaymentOfReceipt(invoice, payment);
		if (!stored) {
			throw new NotFoundException('The payment of this receipt was not found');
		}

		const { invoiceNumber, toContact } = stored.invoice;
		const fromOrganization = { ...stored.invoice.fromOrganization, tenantId: RequestContext.currentTenantId() };

		try {
			const { primaryEmail: recipientEmail, name: recipientName } = toContact;

			await this.emailService.sendPaymentReceipt(
				languageCode,
				recipientEmail,
				recipientName,
				invoiceNumber,
				stored.amount,
				stored.currency,
				fromOrganization,
				origin
			);

			return true;
		} catch (error) {
			return false;
		}
	}

	/**
	 * The stored payment a receipt is for, with its invoice, the client and the issuing organization.
	 *
	 * The web app sends the payment with its id. The GraphQL input carries none, so the payment is then found by what
	 * the input states of it: an invoice's number is unique in its tenant.
	 *
	 * @param invoice The invoice as the request states it; its organization is already checked to be the caller's.
	 * @param payment The payment as the request states it.
	 * @returns The payment, or `null` when the organization holds no such payment.
	 */
	private async findPaymentOfReceipt(invoice: IInvoice, payment: IPayment): Promise<Payment | null> {
		const tenantId = RequestContext.currentTenantId();
		const { invoiceNumber, fromOrganization } = invoice;
		const { id, amount, currency } = payment;
		const issuedByOrganization = { tenantId, fromOrganizationId: fromOrganization.id };
		const relations = { invoice: { toContact: true, fromOrganization: true } };

		if (isSent(id)) {
			return await this.typeOrmPaymentRepository.findOne({
				where: { id, tenantId, invoice: issuedByOrganization },
				relations
			});
		}

		// A condition without a value is left out of the query, which would then answer another payment
		const isDescribed = [invoiceNumber, amount, currency].every(isSent);
		if (!isDescribed) {
			return null;
		}

		return await this.typeOrmPaymentRepository.findOne({
			where: { tenantId, amount, currency, invoice: { ...issuedByOrganization, invoiceNumber } },
			relations
		});
	}

	/**
	 * Paginates PaymentEntity records using custom filters.
	 *
	 * @param filter - The pagination parameters including custom filters.
	 * @returns A promise resolving to paginated PaymentEntity data.
	 */
	public pagination(filter?: BaseQueryDTO<any>): Promise<IPagination<IPayment>> {
		if (filter?.where) {
			const { where } = filter;

			// Apply like filter for the note field.
			if (where.note) {
				filter.where['note'] = Raw((alias: string) => `${alias} ${LIKE_OPERATOR} :note`, {
					note: `%${where.note}%`
				});
			}

			// Apply date range filter for paymentDate field
			if (where.paymentDate) {
				const { startDate, endDate } = where.paymentDate as IDateRangePicker;

				const start = startDate ? moment.utc(startDate) : moment().startOf('month').utc();
				const end = endDate ? moment.utc(endDate) : moment().endOf('month').utc();

				filter['where']['paymentDate'] = Between<string>(
					start.format('YYYY-MM-DD HH:mm:ss'),
					end.format('YYYY-MM-DD HH:mm:ss')
				);
			}

			// Apply filter for the tags field
			if (where.tags) {
				const { tags } = where;

				filter['where']['tags'] = {
					id: In(tags as Array<ID>)
				};
			}
		}

		return super.paginate(filter ?? {});
	}
}
