import { Injectable } from '@nestjs/common';
import { DeepPartial, FindOptionsWhere, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID } from '@gauzy/contracts';
import { RequestContext, assertPlainReferencesNotForeign } from '@gauzy/core';
import { OrderAddress } from './order-address.entity';
import { TypeOrmOrderAddressRepository } from './repository/type-orm-order-address.repository';
import { MikroOrmOrderAddressRepository } from './repository/mikro-orm-order-address.repository';
import { OrderCrudService } from '../order-crud.service';
import { ORDER_ADDRESS_REFERENCES } from '../order.references';

/**
 * the frozen addresses of an order. The rows are written once at placement and only rewritten by an applied ADDRESS_UPDATE change.
 */
@Injectable()
export class OrderAddressService extends OrderCrudService<OrderAddress> {
	constructor(
		readonly typeOrmOrderAddressRepository: TypeOrmOrderAddressRepository,
		readonly mikroOrmOrderAddressRepository: MikroOrmOrderAddressRepository
	) {
		super(typeOrmOrderAddressRepository, mikroOrmOrderAddressRepository);
	}

	/**
	 * Creates an address, refusing one that names an address book entry of another tenant.
	 *
	 * @param entity The row to create.
	 * @returns The created row.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async create(entity: DeepPartial<OrderAddress>): Promise<OrderAddress> {
		await this.assertReferences(entity);

		return super.create(entity);
	}

	/**
	 * Changes an address, refusing a change that names an address book entry of another tenant.
	 *
	 * @param id The row, or the conditions that select the rows to change.
	 * @param partialEntity The fields to change.
	 * @returns The update result, as the base class answers it.
	 * @throws ForbiddenException when a reference names a row of another tenant.
	 */
	public async update(
		id: ID | FindOptionsWhere<OrderAddress>,
		partialEntity: QueryDeepPartialEntity<OrderAddress>
	): Promise<OrderAddress | UpdateResult> {
		await this.assertReferences(partialEntity);

		return super.update(id, partialEntity);
	}

	/** Holds the plain id columns of a row to the caller's tenant (`order.references.ts`). */
	private async assertReferences(payload: object): Promise<void> {
		await assertPlainReferencesNotForeign(
			this.typeOrmOrderAddressRepository.manager,
			payload,
			ORDER_ADDRESS_REFERENCES,
			RequestContext.currentTenantId()
		);
	}
}