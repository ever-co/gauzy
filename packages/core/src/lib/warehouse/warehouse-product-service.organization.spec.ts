/**
 * This import must stay first, before any import that pulls a core service: see `product.service.spec.ts` for the
 * cycle it avoids.
 */
import '../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { WarehouseProductService } from './warehouse-product-service';

/**
 * The stock of a warehouse is read and written through the repositories directly, so the organization the caller is
 * acting in is stated by the service itself: a warehouse of another organization of the tenant answers as one that
 * does not exist.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const OTHER_ORGANIZATION = '00000000-0000-4000-8000-0000000000fe';
const ROW = '00000000-0000-4000-8000-000000000010';

function harness(rowOrganizationId: string | null, role: RolesEnum = RolesEnum.DATA_ENTRY) {
	const row = () => ({ id: ROW, tenantId: TENANT, organizationId: rowOrganizationId, quantity: 1, variants: [] });
	const save = jest.fn(async (value: unknown) => value);
	const products = {
		find: jest.fn(async () => [row()]),
		findOneBy: jest.fn(async () => row()),
		findOne: jest.fn(async () => row()),
		save
	};
	const warehouses = { findOneBy: jest.fn(async () => row()) };
	const variants = { findOne: jest.fn(async () => ({ ...row(), warehouseProduct: row() })), save };
	const catalogue = { find: jest.fn(async () => [{ id: ROW, variants: [] }]) };

	jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user', tenantId: TENANT } as never);
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORGANIZATION);
	jest.spyOn(RequestContext, 'hasRoles').mockImplementation((roles) => roles.includes(role));

	const service = new WarehouseProductService(
		products as never,
		{} as never,
		warehouses as never,
		variants as never,
		catalogue as never
	);

	return { service, save };
}

afterEach(() => jest.restoreAllMocks());

describe('WarehouseProductService: the stock of another organization of the tenant', () => {
	it('is left out of the list', async () => {
		const { service } = harness(OTHER_ORGANIZATION);

		await expect(service.getAllWarehouseProducts(ROW)).resolves.toEqual([]);
	});

	it('receives no product', async () => {
		const { service, save } = harness(OTHER_ORGANIZATION);

		await expect(service.createWarehouseProductBulk([{ productId: ROW } as never], ROW)).rejects.toBeInstanceOf(
			NotFoundException
		);
		expect(save).not.toHaveBeenCalled();
	});

	it('keeps its quantities', async () => {
		const { service, save } = harness(OTHER_ORGANIZATION);

		await expect(service.updateWarehouseProductQuantity(ROW, 5)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.updateWarehouseProductVariantQuantity(ROW, 5)).rejects.toBeInstanceOf(NotFoundException);
		expect(save).not.toHaveBeenCalled();
	});
});

describe('WarehouseProductService: the stock the caller may reach', () => {
	it.each([
		['of the organization of the caller', ORGANIZATION, RolesEnum.DATA_ENTRY],
		['stored without an organization', null, RolesEnum.DATA_ENTRY],
		['of any organization, for a tenant admin', OTHER_ORGANIZATION, RolesEnum.ADMIN]
	])('is read and written when it is %s', async (_, organizationId, role) => {
		const { service, save } = harness(organizationId, role);

		await expect(service.getAllWarehouseProducts(ROW)).resolves.toHaveLength(1);
		await service.updateWarehouseProductQuantity(ROW, 5);
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: ROW, quantity: 5 }));
	});
});
