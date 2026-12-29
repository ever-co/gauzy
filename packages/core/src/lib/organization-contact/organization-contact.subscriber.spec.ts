/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { OrganizationContactSubscriber } from './organization-contact.subscriber';

type Row = Record<string, unknown>;

/** What the subscriber makes of a write that states these members, on create and on update. */
const WRITES: ReadonlyArray<[string, (row: Row) => Promise<Row>]> = [
	['a create', (row) => written('beforeEntityCreate', row)],
	['an update', (row) => written('beforeEntityUpdate', row)]
];

async function written(hook: 'beforeEntityCreate' | 'beforeEntityUpdate', row: Row): Promise<Row> {
	const entity = { imageUrl: 'https://acme.example/logo.png', ...row };
	await new OrganizationContactSubscriber()[hook](entity as never);
	return entity;
}

describe.each(WRITES)('the lookup keys of a contact in %s', (_write, write) => {
	it('mirror the phone, the name, the website and the address', async () => {
		expect(
			await write({
				name: 'Acme GmbH',
				primaryPhone: '(555) 010-2030',
				primaryEmail: ' Info@Acme.example ',
				contact: { website: 'www.acme.example' }
			})
		).toMatchObject({
			nameKey: 'acme',
			phoneKey: '5550102030',
			emailKey: 'info@acme.example',
			websiteDomain: 'acme.example'
		});
	});

	it('are cleared with a value that is stated but empty', async () => {
		expect(await write({ primaryPhone: '', contact: { website: null } })).toMatchObject({
			phoneKey: null,
			websiteDomain: null
		});
	});

	it('are left alone where the write says nothing about the value', async () => {
		const row = await write({ creditLimit: 100, contact: { city: 'Sofia' } });

		for (const key of ['phoneKey', 'nameKey', 'websiteDomain', 'emailKey']) {
			expect(row).not.toHaveProperty(key);
		}
	});

	it('replace a key the caller states', async () => {
		expect(await write({ name: 'Acme', nameKey: 'another name' })).toMatchObject({ nameKey: 'acme' });
	});
});
