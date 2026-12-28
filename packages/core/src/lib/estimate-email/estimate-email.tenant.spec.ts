import '../core/entities/internal';

import { TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR } from '@gauzy/config';
import { IInvoice } from '@gauzy/contracts';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '../core/context';
import { EstimateEmailService } from './estimate-email.service';

/**
 * The record of a document's email, with the token its recipient answers with, is written for an invoice of the
 * caller's tenant only. The invoice was read by its id alone, so the id of another tenant's invoice got a row and a
 * token naming that tenant's organization.
 *
 * The invoice table is a real SQLite one, with the platform's own setting for a condition that has no value.
 */
const InvoiceSchema = new EntitySchema<IInvoice>({
	name: 'InvoiceSpecRow',
	tableName: 'invoice_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		tenantId: { type: 'varchar' },
		organizationId: { type: 'varchar' }
	},
	relations: {
		organization: { type: 'many-to-one', target: 'OrganizationSpecRow', joinColumn: { name: 'organizationId' } }
	}
});

const OrganizationSchema = new EntitySchema({
	name: 'OrganizationSpecRow',
	tableName: 'organization_spec_row',
	columns: {
		id: { primary: true, type: 'varchar' },
		inviteExpiryPeriod: { type: 'int' },
		convertAcceptedEstimates: { type: 'boolean' }
	}
});

describe('EstimateEmailService.createEstimateEmail: an invoice of the caller’s tenant', () => {
	let dataSource: DataSource;
	let service: EstimateEmailService;
	let save: jest.Mock;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [InvoiceSchema, OrganizationSchema],
			synchronize: true,
			logging: false,
			invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
		});
		await dataSource.initialize();

		for (const name of ['mine', 'theirs']) {
			await dataSource
				.getRepository('OrganizationSpecRow')
				.insert({ id: `organization-${name}`, inviteExpiryPeriod: 7, convertAcceptedEstimates: true });
			await dataSource
				.getRepository('InvoiceSpecRow')
				.insert({ id: `invoice-${name}`, tenantId: `tenant-${name}`, organizationId: `organization-${name}` });
		}
	});

	afterAll(async () => {
		await dataSource?.destroy();
	});

	beforeEach(() => {
		save = jest.fn(async (row: Record<string, unknown>) => ({ ...row, id: 'estimate-email-1' }));
		service = Object.create(EstimateEmailService.prototype) as EstimateEmailService;
		Object.assign(service, { typeOrmInvoiceRepository: dataSource.getRepository('InvoiceSpecRow'), save });
	});

	afterEach(() => jest.restoreAllMocks());

	it('writes the row for an invoice of the caller’s tenant, with its organization’s settings', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-mine');

		await expect(service.createEstimateEmail('invoice-mine', 'buyer@example.com')).resolves.toMatchObject({
			email: 'buyer@example.com',
			tenantId: 'tenant-mine',
			organizationId: 'organization-mine',
			convertAcceptedEstimates: true
		});
	});

	it('writes nothing for an invoice of another tenant', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-mine');

		await expect(service.createEstimateEmail('invoice-theirs', 'buyer@example.com')).rejects.toThrow();
		expect(save).not.toHaveBeenCalled();
	});

	it('writes nothing when no tenant is known', async () => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(null);

		await expect(service.createEstimateEmail('invoice-theirs', 'buyer@example.com')).rejects.toThrow();
		expect(save).not.toHaveBeenCalled();
	});
});
