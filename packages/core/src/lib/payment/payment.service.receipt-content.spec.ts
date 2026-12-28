/**
 * Load the entity graph FIRST, as the application does (see payment.service.receipt.spec.ts).
 */
import '../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { IPayment, LanguagesEnum } from '@gauzy/contracts';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context';
import { Invoice } from '../invoice/invoice.entity';
import { ColumnNumericTransformerPipe } from '../shared/pipes';
import { PaymentService } from './payment.service';

/**
 * A receipt goes out in the organization's name, so what it states and who receives it come from the stored payment
 * and its invoice. The recipient, the amount and the invoice number were taken from the request as sent.
 *
 * The tables are real SQLite ones, with the platform's own setting for a condition that has no value. The payment is
 * read through TypeORM under both ORM settings.
 */
const TENANT = 'tenant-1';
const MINE = 'organization-mine';
const OTHER = 'organization-other';

const numeric = { type: 'numeric', nullable: true, transformer: new ColumnNumericTransformerPipe() } as const;

const OrganizationSchema = new EntitySchema({
	name: 'OrganizationSpecRow',
	tableName: 'organization_spec_row',
	columns: { id: { primary: true, type: 'varchar' }, tenantId: { type: 'varchar' }, name: { type: 'varchar' } }
});

const ContactSchema = new EntitySchema({
	name: 'ContactSpecRow',
	tableName: 'contact_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		name: { type: 'varchar' },
		primaryEmail: { type: 'varchar', nullable: true }
	}
});

const InvoiceSchema = new EntitySchema<Invoice>({
	name: 'InvoiceSpecRow',
	tableName: 'invoice_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		invoiceNumber: numeric,
		fromOrganizationId: { type: 'varchar' },
		toContactId: { type: 'varchar', nullable: true }
	},
	relations: {
		fromOrganization: {
			type: 'many-to-one',
			target: 'OrganizationSpecRow',
			joinColumn: { name: 'fromOrganizationId' }
		},
		toContact: { type: 'many-to-one', target: 'ContactSpecRow', joinColumn: { name: 'toContactId' } }
	}
});

const PaymentSchema = new EntitySchema<IPayment>({
	name: 'PaymentSpecRow',
	tableName: 'payment_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		amount: numeric,
		currency: { type: 'varchar' },
		invoiceId: { type: 'varchar', nullable: true }
	},
	relations: {
		invoice: { type: 'many-to-one', target: 'InvoiceSpecRow', joinColumn: { name: 'invoiceId' } }
	}
});

describe('PaymentService.sendReceipt: what the receipt states', () => {
	let dataSource: DataSource;
	let sendPaymentReceipt: jest.Mock;
	let service: PaymentService;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [OrganizationSchema, ContactSchema, InvoiceSchema, PaymentSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		await dataSource.getRepository('OrganizationSpecRow').insert([
			{ id: MINE, tenantId: TENANT, name: 'Mine' },
			{ id: OTHER, tenantId: TENANT, name: 'Other' }
		]);
		await dataSource
			.getRepository('ContactSpecRow')
			.insert({ id: 'contact-1', name: 'Client', primaryEmail: 'client@example.com' });
		await dataSource.getRepository('InvoiceSpecRow').insert([
			{
				id: 'invoice-7',
				tenantId: TENANT,
				invoiceNumber: 7,
				fromOrganizationId: MINE,
				toContactId: 'contact-1'
			},
			{ id: 'invoice-8', tenantId: TENANT, invoiceNumber: 8, fromOrganizationId: MINE, toContactId: null },
			{
				id: 'invoice-9',
				tenantId: TENANT,
				invoiceNumber: 9,
				fromOrganizationId: OTHER,
				toContactId: 'contact-1'
			}
		]);
		await dataSource.getRepository('PaymentSpecRow').insert([
			{ id: 'payment-first', tenantId: TENANT, amount: 40, currency: 'USD', invoiceId: 'invoice-7' },
			{ id: 'payment-second', tenantId: TENANT, amount: 100.5, currency: 'USD', invoiceId: 'invoice-7' },
			{ id: 'payment-no-client', tenantId: TENANT, amount: 5, currency: 'USD', invoiceId: 'invoice-8' },
			{ id: 'payment-other', tenantId: TENANT, amount: 60, currency: 'USD', invoiceId: 'invoice-9' },
			{ id: 'payment-foreign', tenantId: 'tenant-2', amount: 70, currency: 'USD', invoiceId: 'invoice-7' }
		]);
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(() => {
		const payments = dataSource.getRepository('PaymentSpecRow');
		// The membership lookup: the caller belongs to their own organization only.
		jest.spyOn(payments.manager, 'count').mockImplementation(async (_entity, options: any) =>
			options.where.organizationId === MINE ? 1 : 0
		);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user-1');
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(MINE);

		sendPaymentReceipt = jest.fn().mockResolvedValue(undefined);
		service = new PaymentService(payments as any, {} as any, { sendPaymentReceipt } as any);
	});

	afterEach(() => jest.restoreAllMocks());

	const stated = {
		invoiceNumber: 7,
		toContact: { primaryEmail: 'client@example.com', name: 'Client' },
		fromOrganization: { id: MINE, name: 'Mine' }
	};

	const send = (invoice: Record<string, unknown>, payment: Record<string, unknown>) =>
		service.sendReceipt(LanguagesEnum.ENGLISH, invoice as any, payment as any, 'https://app.example.test');

	const expectReceiptOfTheSecondPayment = () => {
		expect(sendPaymentReceipt).toHaveBeenCalledTimes(1);
		expect(sendPaymentReceipt).toHaveBeenCalledWith(
			LanguagesEnum.ENGLISH,
			'client@example.com',
			'Client',
			7,
			100.5,
			'USD',
			expect.objectContaining({ id: MINE, name: 'Mine', tenantId: TENANT }),
			'https://app.example.test'
		);
	};

	it('sends the receipt of the payment the web app names, as it is stored', async () => {
		await expect(
			send({ id: 'invoice-7', ...stated }, { id: 'payment-second', amount: 100.5, currency: 'USD' })
		).resolves.toBe(true);

		expectReceiptOfTheSecondPayment();
	});

	it('states the stored payment to the stored client, whatever else the request says', async () => {
		await send(
			{
				invoiceNumber: 999,
				toContact: { primaryEmail: 'someone.else@example.com', name: 'Someone Else' },
				fromOrganization: { id: MINE, name: 'Another Name' }
			},
			{ id: 'payment-second', amount: 9000, currency: 'EUR' }
		);

		expectReceiptOfTheSecondPayment();
	});

	it('finds the payment a request without ids describes, as the GraphQL input does', async () => {
		await expect(send({ ...stated, invoiceNumber: '7' }, { amount: '100.5', currency: 'USD' })).resolves.toBe(true);

		expectReceiptOfTheSecondPayment();
	});

	it.each([
		['an amount the invoice was never paid', stated, { amount: 9000, currency: 'USD' }],
		['a payment without its amount', stated, { currency: 'USD' }],
		[
			'a payment without its invoice number',
			{ ...stated, invoiceNumber: undefined },
			{ amount: 40, currency: 'USD' }
		],
		['a payment of another organization', stated, { id: 'payment-other' }],
		['a payment of another tenant', stated, { id: 'payment-foreign' }]
	])('sends nothing for %s', async (_case, invoice, payment) => {
		await expect(send(invoice, payment)).rejects.toBeInstanceOf(NotFoundException);
		expect(sendPaymentReceipt).not.toHaveBeenCalled();
	});

	it('still answers that nothing was sent when the invoice has no client', async () => {
		await expect(send(stated, { id: 'payment-no-client' })).resolves.toBe(false);
		expect(sendPaymentReceipt).not.toHaveBeenCalled();
	});
});
