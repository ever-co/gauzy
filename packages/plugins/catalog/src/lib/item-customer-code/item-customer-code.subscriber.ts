import { EventSubscriber } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { BaseEntityEventSubscriber } from '@gauzy/core';
import { ItemCustomerCode } from './item-customer-code.entity';

/** The owner of a customer code, as a write states it. */
type CustomerCodeOwner = Pick<ItemCustomerCode, 'contact' | 'contactId' | 'contactGroup' | 'contactGroupId'>;

/**
 * The id one side of the owner is written with. A relation that names a row wins over the scalar id, even a
 * different one, because both ORMs write the column from the relation then (as the core CRUD service resolves a
 * relation beside its id mirror); a relation set to null clears that side whatever id the entity still holds from
 * its load. Otherwise the scalar id is the one written.
 */
function ownerIdOf(relation: { id?: ID } | null | undefined, scalarId: ID | null | undefined): ID | null | undefined {
	if (relation === null) {
		return null;
	}
	const relationId = relation?.id;
	if (relationId) {
		return relationId;
	}
	return scalarId;
}

/**
 * The `ownerKey` of a customer code's owner: `contact:<id>` for a customer, `group:<id>` for a customer group, or
 * undefined when the write names neither.
 */
export function customerCodeOwnerKey(owner: CustomerCodeOwner): string | undefined {
	const contactId = ownerIdOf(owner.contact, owner.contactId);
	if (contactId) {
		return `contact:${contactId}`;
	}
	const contactGroupId = ownerIdOf(owner.contactGroup, owner.contactGroupId);
	if (contactGroupId) {
		return `group:${contactGroupId}`;
	}
	return undefined;
}

/**
 * Derives `ownerKey` from the owner before every create and update, on TypeORM and MikroORM, so a write that
 * reassigns a code to another owner moves its key too. A write that names no owner (an update of the code alone)
 * keeps the key the row has.
 */
@EventSubscriber()
export class ItemCustomerCodeSubscriber extends BaseEntityEventSubscriber<ItemCustomerCode> {
	listenTo() {
		return ItemCustomerCode;
	}

	async beforeEntityCreate(entity: ItemCustomerCode): Promise<void> {
		this.deriveOwnerKey(entity);
	}

	async beforeEntityUpdate(entity: ItemCustomerCode): Promise<void> {
		this.deriveOwnerKey(entity);
	}

	private deriveOwnerKey(entity: ItemCustomerCode): void {
		const ownerKey = customerCodeOwnerKey(entity);
		if (ownerKey === undefined) {
			return;
		}
		entity.ownerKey = ownerKey;
	}
}
