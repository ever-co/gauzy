/**
 * This import must stay FIRST: the entity graph has to finish initializing before anything applies the custom
 * validators. See invite-accept.security.spec.ts.
 */
import '../../core/entities/internal';
import { PickType } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { INVITE_ADDRESS_FILE_MAX_BYTES } from '@gauzy/contracts';
import { InviteDTO } from './invite.dto';

/** The address fields of the body of `POST /invite/emails`, apart from the tenant and organization checks. */
class InviteAddressFields extends PickType(InviteDTO, [
	'emailIds',
	'addressFile',
	'accessProfileId',
	'reportPerAddress'
] as const) {}

async function invalidFieldsOf(body: Record<string, unknown>): Promise<string[]> {
	const errors = await validate(plainToInstance(InviteAddressFields, body));
	return errors.map((error) => error.property);
}

describe('InviteDTO address fields', () => {
	it('still requires typed addresses from a body without a file of addresses', async () => {
		expect(await invalidFieldsOf({ emailIds: ['marie@example.com'] })).toEqual([]);
		expect(await invalidFieldsOf({ emailIds: [] })).toEqual(['emailIds']);
		expect(await invalidFieldsOf({})).toEqual(['emailIds']);
	});

	it('accepts a file of addresses in place of typed addresses', async () => {
		expect(await invalidFieldsOf({ emailIds: [], addressFile: 'marie@example.com' })).toEqual([]);
		expect(await invalidFieldsOf({ addressFile: 'marie@example.com', reportPerAddress: true })).toEqual([]);
	});

	it('refuses typed addresses that are not a list, beside a file of addresses too', async () => {
		expect(await invalidFieldsOf({ emailIds: 'marie@example.com', addressFile: 'leon@example.com' })).toEqual([
			'emailIds'
		]);
		expect(await invalidFieldsOf({ emailIds: null, addressFile: 'leon@example.com' })).toEqual([]);
	});

	it('refuses a file over the limit, a profile that is not an id and an ask that is not a boolean', async () => {
		const tooLarge = 'a'.repeat(INVITE_ADDRESS_FILE_MAX_BYTES + 1);

		expect(await invalidFieldsOf({ addressFile: tooLarge })).toEqual(['addressFile']);
		expect(await invalidFieldsOf({ emailIds: ['marie@example.com'], accessProfileId: 'support' })).toEqual([
			'accessProfileId'
		]);
		expect(await invalidFieldsOf({ emailIds: ['marie@example.com'], reportPerAddress: 'yes' })).toEqual([
			'reportPerAddress'
		]);
	});
});
