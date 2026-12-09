/**
 * This import must stay first, before any import that pulls a core entity: see `channel.controller.spec.ts` for the
 * cycle it avoids.
 */
import './internal';

import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { BaseEntityEnum, EntitySubscriptionTypeEnum, RecordTypeScopeEnum } from '@gauzy/contracts';
import { CreateCommentDTO } from '../../comment/dto/create-comment.dto';
import { CreateEntitySubscriptionDTO } from '../../entity-subscription/dto/create-entity-subscription.dto';
import { registerRecordTypes } from '../../record-type/record-type.registry';

/**
 * The `entity` of a per-entity record (a comment, a follower, a mention, an activity) names the record it hangs on.
 * A record type a plugin registers is accepted there; every other value keeps the `BaseEntityEnum` check, with the
 * same message as before.
 */
describe('BasePerEntityType.entity: BaseEntityEnum values and registered record type keys', () => {
	// As the create routes run it.
	const pipe = new ValidationPipe({ whitelist: true });
	const RECORD_ID = '6d7c4a3e-1b2f-4c5d-8e9f-0a1b2c3d4e5f';

	const comment = (entity: unknown) => ({
		comment: 'Asked Acme for the signed delivery note',
		entity,
		entityId: RECORD_ID
	});
	const follower = (entity: unknown) => ({ type: EntitySubscriptionTypeEnum.MANUAL, entity, entityId: RECORD_ID });

	/** What the pipe says about `entity` when it refuses a body; nothing when it accepts the field. */
	async function refusalOf(body: object, metatype: new () => object): Promise<string[]> {
		try {
			await pipe.transform({ ...body }, { type: 'body', metatype, data: '' });
			return [];
		} catch (error) {
			const response = (error as BadRequestException).getResponse() as { message: string[] };
			return response.message.filter((message) => message.startsWith('entity '));
		}
	}

	beforeAll(() => {
		registerRecordTypes([
			{
				key: 'PurchaseOrder',
				entity: 'PurchaseOrder',
				labels: { singular: 'Purchase order', plural: 'Purchase orders' },
				scope: RecordTypeScopeEnum.ORGANIZATION,
				permissions: { view: ['PURCHASE_ORDERS_VIEW'], edit: ['PURCHASE_ORDERS_EDIT'] }
			}
		]);
	});

	it.each([
		['a comment', comment, CreateCommentDTO],
		['a follower', follower, CreateEntitySubscriptionDTO]
	])('accepts %s on a record type a plugin registered', async (_label, body, metatype) => {
		expect(await refusalOf(body('PurchaseOrder'), metatype)).toEqual([]);
	});

	it.each([
		['a comment', comment, CreateCommentDTO],
		['a follower', follower, CreateEntitySubscriptionDTO]
	])('accepts %s on every BaseEntityEnum value, as before', async (_label, body, metatype) => {
		for (const entity of Object.values(BaseEntityEnum)) {
			expect(await refusalOf(body(entity), metatype)).toEqual([]);
		}
	});

	it.each([
		['a comment', comment, CreateCommentDTO],
		['a follower', follower, CreateEntitySubscriptionDTO]
	])('refuses %s on a key nothing declares, with the enum message', async (_label, body, metatype) => {
		const messages = await refusalOf(body('Vehicle'), metatype);

		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatch(/^entity must be one of the following values: /);
	});

	it('refuses an empty entity, as before', async () => {
		const messages = await refusalOf(comment(''), CreateCommentDTO);

		expect(messages).toEqual(expect.arrayContaining(['entity should not be empty']));
	});
});
