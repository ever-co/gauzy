/**
 * `@gauzy/core` boots the whole application graph from its barrel, so the names this controller reads from it
 * are doubled, and so are the two services it calls: this suite pins what the line surface asks of them.
 */
jest.mock('@gauzy/core', () => {
	const pass = () => () => undefined;

	return {
		AbstractValidationPipe: class {
			transform(value: unknown): unknown {
				return value;
			}
		},
		BaseQueryDTO: class {},
		CrudController: class {},
		FeatureFlagGuard: class {},
		PermissionGuard: class {},
		Permissions: pass,
		TenantOrganizationBaseDTO: class {},
		TenantPermissionGuard: class {},
		UUIDValidationPipe: class {},
		UseValidationPipe: pass
	};
});
jest.mock('@gauzy/common', () => ({ FeatureFlag: () => () => undefined }));
jest.mock('../purchase-order/purchase-order.service', () => ({ PurchaseOrderService: class {} }));
jest.mock('./purchase-order-line.service', () => ({ PurchaseOrderLineService: class {} }));
jest.mock('./purchase-order-line.entity', () => ({ PurchaseOrderLine: class {} }));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { PurchaseOrderLineController } from './purchase-order-line.controller';

/**
 * The controller over two orders and one line of the first.
 *
 * @param closed The orders that have left `DRAFT`.
 */
function lineSurface(closed: string[] = []) {
	const calls: string[] = [];
	const lineService = {
		findOneByIdString: jest.fn(async (id: string) => ({ id, purchaseOrderId: 'order-1' })),
		update: jest.fn(async (id: string, _changes: Record<string, unknown>) => {
			calls.push(`update ${id}`);
		}),
		assertChangeable: jest.fn(async () => undefined),
		addLine: jest.fn(async (id: string, _input: object, _context: object, beforeWrite: () => Promise<unknown>) => {
			await beforeWrite();
			calls.push(`add ${id}`);

			return { id: 'line-2' };
		}),
		delete: jest.fn(async (id: string) => {
			calls.push(`delete ${id}`);
		}),
		rewriteLineTotals: jest.fn(async (id: string) => {
			calls.push(`lines ${id}`);
		})
	};
	const draftOf = (id: string) => {
		if (closed.includes(id)) {
			throw new ConflictException('PURCHASE_ORDER_INVALID_STATE');
		}

		return { id, currency: 'USD' };
	};
	const orderService = {
		assertEditable: jest.fn(async (id: string) => draftOf(id)),
		openForAmendment: jest.fn(async (id: string) => {
			const order = draftOf(id);
			calls.push(`open ${id}`);

			return order;
		}),
		recomputeTotalsFor: jest.fn(async (id: string) => {
			calls.push(`totals ${id}`);
		})
	};

	return {
		calls,
		lineService,
		controller: new PurchaseOrderLineController(lineService as never, orderService as never)
	};
}

describe('PurchaseOrderLineController', () => {
	it('opens the order for amendment before the line changes, and restates its totals after', async () => {
		const surface = lineSurface();

		await surface.controller.update('line-1', { quantity: '3' } as never);

		expect(surface.calls).toEqual(['open order-1', 'update line-1', 'lines order-1', 'totals order-1']);
	});

	it('opens and restates both orders when a line is moved to another one', async () => {
		const surface = lineSurface();

		await surface.controller.update('line-1', { purchaseOrderId: 'order-2' } as never);

		expect(surface.calls).toEqual([
			'open order-1',
			'open order-2',
			'update line-1',
			'lines order-1',
			'totals order-1',
			'lines order-2',
			'totals order-2'
		]);
	});

	it('refuses to move a line to an order that has left the draft', async () => {
		const surface = lineSurface(['order-2']);

		await expect(
			surface.controller.update('line-1', { purchaseOrderId: 'order-2' } as never)
		).rejects.toBeInstanceOf(ConflictException);
		expect(surface.lineService.update).not.toHaveBeenCalled();
		expect(surface.calls).toEqual([]);
	});

	it('leaves the approval of an order alone when the change of its line is refused', async () => {
		const surface = lineSurface();
		surface.lineService.assertChangeable.mockRejectedValue(new BadRequestException());

		await expect(surface.controller.update('line-1', { quantity: '0' } as never)).rejects.toBeInstanceOf(
			BadRequestException
		);
		expect(surface.calls).toEqual([]);
	});

	it('opens the order for amendment once a new line is accepted, right before it is written', async () => {
		const surface = lineSurface();

		await surface.controller.create({ purchaseOrderId: 'order-1', variantId: 'variant-1' } as never);

		expect(surface.calls).toEqual(['open order-1', 'add order-1', 'lines order-1', 'totals order-1']);
	});

	it('leaves the approval of an order alone when a new line is refused', async () => {
		const surface = lineSurface();
		surface.lineService.addLine.mockRejectedValue(new BadRequestException());

		await expect(
			surface.controller.create({ purchaseOrderId: 'order-1', variantId: 'variant-1' } as never)
		).rejects.toBeInstanceOf(BadRequestException);
		expect(surface.calls).toEqual([]);
	});

	it('writes none of the counters and derived figures a client states', async () => {
		const surface = lineSurface();

		await surface.controller.update('line-1', {
			note: 'left dock',
			receivedQuantity: '9',
			damagedQuantity: '9',
			billedQuantity: '0',
			total: '1'
		} as never);

		expect(surface.lineService.update).toHaveBeenCalledWith('line-1', { note: 'left dock' });
	});

	it('opens the order for amendment before a line is removed', async () => {
		const surface = lineSurface();

		await surface.controller.delete('line-1');

		expect(surface.calls.slice(0, 2)).toEqual(['open order-1', 'delete line-1']);
	});
});
