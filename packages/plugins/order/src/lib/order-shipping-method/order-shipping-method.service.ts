import { Injectable } from '@nestjs/common';
import { DeepPartial, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID } from '@gauzy/contracts';
import { RequestContext, assertPlainReferencesNotForeign } from '@gauzy/core';
import { OrderShippingMethod } from './order-shipping-method.entity';
import { TypeOrmOrderShippingMethodRepository } from './repository/type-orm-order-shipping-method.repository';
import { MikroOrmOrderShippingMethodRepository } from './repository/mikro-orm-order-shipping-method.repository';
import { OrderCrudService } from '../order-crud.service';
import { ORDER_SHIPPING_METHOD_REFERENCES } from '../order.references';

/**
 * the delivery choices frozen on an order. Their amounts are snapshots and their sum is the order shipping subtotal.
 */
@Injectable()
export class OrderShippingMethodService extends OrderCrudService<OrderShippingMethod> {
	constructor(
		readonly typeOrmOrderShippingMethodRepository: TypeOrmOrderShippingMethodRepository,
		readonly mikroOrmOrderShippingMethodRepository: MikroOrmOrderShippingMethodRepository
	) {
		super(typeOrmOrderShippingMethodRepository, mikroOrmOrderShippingMethodRepository);
	}

	/**
	 * Creates a delivery choice, refusing one that names a shipping option or a tax class of another tenant.
	 *
	 * @param entity The row to create.
	 * @returns The created row.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async create(entity: DeepPartial<OrderShippingMethod>): Promise<OrderShippingMethod> {
		await this.assertReferences(entity);

		return super.create(entity);
	}

	/**
	 * Changes a delivery choice, refusing a change that names a shipping option or a tax class of another tenant.
	 *
	 * @param id The row, or the conditions that select the rows to change.
	 * @param partialEntity The fields to change.
	 * @returns The update result, as the base class answers it.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async update(
		id: ID | FindOptionsWhere<OrderShippingMethod>,
		partialEntity: QueryDeepPartialEntity<OrderShippingMethod>
	): Promise<OrderShippingMethod | UpdateResult> {
		await this.assertReferences(partialEntity);

		return super.update(id, partialEntity);
	}

	/** Holds the plain id columns of a row to the caller's tenant (`order.references.ts`). */
	private async assertReferences(payload: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmOrderShippingMethodRepository.manager,
			payload,
			ORDER_SHIPPING_METHOD_REFERENCES,
			RequestContext.currentTenantId()
		);
	}
}