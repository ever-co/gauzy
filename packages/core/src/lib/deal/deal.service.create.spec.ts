import '../core/entities/internal';

import { ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import { TenantAwareCrudService } from '../core/crud/tenant-aware-crud.service';
import { RequestContext } from '../core/context/request-context';
import { DealService } from './deal.service';

const TENANT_ID = 'tenant-1';
const DEAL = { title: 'Renewal', probability: 3, stageId: 'stage-1', organizationId: 'org-1' };

/**
 * `DealService.create` wrapped every failure of the base create in a 400 "Error occurred while creating deal: ...",
 * the refusals for a stage or client of another tenant or organization included: `POST /deals` answered a 403 as
 * a 400. The refusal now keeps its own status and message; any other failure is still answered as before.
 */
describe('DealService.create', () => {
	let service: DealService;
	let baseCreate: jest.SpyInstance;

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_ID);
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		baseCreate = jest.spyOn(TenantAwareCrudService.prototype, 'create');
		service = Object.create(DealService.prototype);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('files the deal under the caller’s tenant', async () => {
		const created = { id: 'deal-1', ...DEAL, tenantId: TENANT_ID };
		baseCreate.mockResolvedValue(created as any);

		await expect(service.create(DEAL)).resolves.toBe(created);
		expect(baseCreate).toHaveBeenCalledWith({ ...DEAL, tenantId: TENANT_ID });
	});

	it('passes a refusal through with its own status and message', async () => {
		const refusal = new ForbiddenException('The record belongs to another tenant');
		baseCreate.mockRejectedValue(refusal);

		await expect(service.create(DEAL)).rejects.toBe(refusal);
		await expect(service.create(DEAL)).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN });
	});

	it('passes any HTTP exception through unchanged', async () => {
		const failure = new HttpException('Conflict', HttpStatus.CONFLICT);
		baseCreate.mockRejectedValue(failure);

		await expect(service.create(DEAL)).rejects.toBe(failure);
	});

	it('still answers any other failure as a 400 that names the cause', async () => {
		baseCreate.mockRejectedValue(new Error('null value in column "title"'));

		const failure = service.create(DEAL);

		await expect(failure).rejects.toBeInstanceOf(HttpException);
		await expect(failure).rejects.toMatchObject({ status: HttpStatus.BAD_REQUEST });
		await expect(failure).rejects.toThrow('Error occurred while creating deal: null value in column "title"');
	});
});
