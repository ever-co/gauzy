/**
 * The owner key of a customer code, as the subscriber derives it through each ORM's own before-write events.
 *
 * `@gauzy/core` is its real entity decorators and subscriber base here; the base entity and the core entities the
 * table references are plain classes, because the barrel boots the whole application.
 */
jest.mock('@gauzy/core', () => {
	class BaseEntity {}

	return {
		...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
		BaseEntityEventSubscriber: jest.requireActual(
			'@gauzy/core/src/lib/core/entities/subscribers/base-entity-event.subscriber'
		).BaseEntityEventSubscriber,
		MikroOrmBaseEntityRepository: class {},
		TenantOrganizationBaseEntity: BaseEntity,
		ContactGroup: class ContactGroup {},
		OrganizationContact: class OrganizationContact {},
		Product: class Product {},
		ProductVariant: class ProductVariant {}
	};
});

import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventArgs } from '@mikro-orm/core';
import { InsertEvent, UpdateEvent } from 'typeorm';
import type { ContactGroup, OrganizationContact } from '@gauzy/core';
import { ItemCustomerCode } from './item-customer-code.entity';
import { ItemCustomerCodeSubscriber } from './item-customer-code.subscriber';

const MARIE = 'ab000000-0000-4000-8000-000000000001';
const ACME_WHOLESALE = 'ac000000-0000-4000-8000-000000000001';
const JEAN = 'ab000000-0000-4000-8000-000000000002';

type Orm = 'typeorm' | 'mikro-orm';

function customerCode(owner: Partial<ItemCustomerCode>): ItemCustomerCode {
	return Object.assign(new ItemCustomerCode(), { code: 'MARIE-001' }, owner);
}

/** A customer as a relation names it: a reference that carries only its id. */
function contact(id: string): OrganizationContact {
	return { id } as OrganizationContact;
}

function contactGroup(id: string): ContactGroup {
	return { id } as ContactGroup;
}

/** Fires the before-insert event of the ORM, as it does before writing a new row. */
async function create(orm: Orm, entity: ItemCustomerCode): Promise<void> {
	process.env.DB_ORM = orm;
	const subscriber = new ItemCustomerCodeSubscriber();
	if (orm === 'typeorm') {
		await subscriber.beforeInsert({ entity } as InsertEvent<ItemCustomerCode>);
		return;
	}
	await subscriber.beforeCreate({ entity } as EventArgs<ItemCustomerCode>);
}

/** Fires the before-update event of the ORM, as a save or a flush of the changed row does. */
async function update(orm: Orm, entity: ItemCustomerCode, changed: Partial<ItemCustomerCode>): Promise<void> {
	process.env.DB_ORM = orm;
	Object.assign(entity, changed);
	const subscriber = new ItemCustomerCodeSubscriber();
	if (orm === 'typeorm') {
		const event = { entity, databaseEntity: entity, updatedColumns: [], updatedRelations: [] };
		await subscriber.beforeUpdate(event as unknown as UpdateEvent<ItemCustomerCode>);
		return;
	}
	const event = { entity, changeSet: { payload: changed } };
	await subscriber.beforeUpdate(event as unknown as EventArgs<ItemCustomerCode>);
}

describe('ItemCustomerCodeSubscriber', () => {
	const previousOrm = process.env.DB_ORM;

	afterAll(() => {
		if (previousOrm === undefined) {
			delete process.env.DB_ORM;
			return;
		}
		process.env.DB_ORM = previousOrm;
	});

	describe.each<Orm>(['typeorm', 'mikro-orm'])('on %s', (orm) => {
		it('keys a new code to its customer, or to its customer group', async () => {
			const forMarie = customerCode({ contactId: MARIE });
			const forWholesale = customerCode({ contactGroupId: ACME_WHOLESALE });

			await create(orm, forMarie);
			await create(orm, forWholesale);

			expect(forMarie.ownerKey).toBe(`contact:${MARIE}`);
			expect(forWholesale.ownerKey).toBe(`group:${ACME_WHOLESALE}`);
		});

		it('moves the key with the owner when a code is reassigned', async () => {
			const code = customerCode({ contactId: MARIE });
			await create(orm, code);

			await update(orm, code, { contactId: null, contactGroupId: ACME_WHOLESALE });
			expect(code.ownerKey).toBe(`group:${ACME_WHOLESALE}`);

			await update(orm, code, { contactId: JEAN, contactGroupId: null });
			expect(code.ownerKey).toBe(`contact:${JEAN}`);
		});

		it('keys a new code to the owner its relation names', async () => {
			const forMarie = customerCode({ contact: contact(MARIE) });
			const forWholesale = customerCode({ contactGroup: contactGroup(ACME_WHOLESALE) });

			await create(orm, forMarie);
			await create(orm, forWholesale);

			expect(forMarie.ownerKey).toBe(`contact:${MARIE}`);
			expect(forWholesale.ownerKey).toBe(`group:${ACME_WHOLESALE}`);
		});

		it('moves the key when an update changes only the relation, over the id loaded with the row', async () => {
			const code = customerCode({ contactId: MARIE, contact: contact(MARIE) });
			await create(orm, code);

			await update(orm, code, { contact: null, contactGroup: contactGroup(ACME_WHOLESALE) });
			expect(code.ownerKey).toBe(`group:${ACME_WHOLESALE}`);

			await update(orm, code, { contactGroup: null, contact: contact(JEAN) });
			expect(code.ownerKey).toBe(`contact:${JEAN}`);
		});

		it('follows the relation when the same write names a different id beside it, as the column is written', async () => {
			const code = customerCode({ contact: contact(JEAN), contactId: MARIE });

			await create(orm, code);

			expect(code.ownerKey).toBe(`contact:${JEAN}`);
		});

		it('replaces a key a write states for another owner', async () => {
			const code = customerCode({ contactId: MARIE, ownerKey: `contact:${JEAN}` });

			await create(orm, code);

			expect(code.ownerKey).toBe(`contact:${MARIE}`);
		});
	});

	it('keeps the key of an update that names no owner', async () => {
		process.env.DB_ORM = 'typeorm';
		const changes = { code: 'MARIE-002' } as ItemCustomerCode;

		const event = { entity: changes } as unknown as UpdateEvent<ItemCustomerCode>;

		await new ItemCustomerCodeSubscriber().beforeUpdate(event);

		expect(changes).toEqual({ code: 'MARIE-002' });
	});

	it('is registered with the plugin', () => {
		const plugin = readFileSync(join(__dirname, '..', 'catalog.plugin.ts'), 'utf8');

		expect(plugin).toMatch(/subscribers:\s*\[[^\]]*\bItemCustomerCodeSubscriber\b/);
	});
});
