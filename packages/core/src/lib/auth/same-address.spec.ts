import { accountsOfAddress, isSameAddress } from './same-address';

describe('the address of an account and the address it was looked up with', () => {
	it.each([
		['ann@example.com', 'ann@example.com'],
		['Ann@Example.com', 'ann@example.com'],
		['ann@example.com', ' ANN@example.com ']
	])('are the same for %s and %s', (stored, given) => {
		expect(isSameAddress(stored, given)).toBe(true);
	});

	it.each([
		['an accent in the domain', 'ann@example.com', 'ann@éxample.com'],
		['an accent in the name', 'ann@example.com', 'änn@example.com'],
		['an invisible character', 'ann@example.com', 'a\uFEFFnn@example.com'],
		['a full-width letter', 'ann@example.com', 'ａnn@example.com'],
		['no stored address', null, 'ann@example.com'],
		['no given address', 'ann@example.com', undefined],
		['no address at all', undefined, undefined]
	])('differ with %s', (_case, stored, given) => {
		expect(isSameAddress(stored, given)).toBe(false);
	});

	it('leaves out the accounts a database only takes for the same', () => {
		const own = { id: 'own', email: 'ann@éxample.com' };
		const other = { id: 'other', email: 'ann@example.com' };

		expect(accountsOfAddress([other, own], 'ann@éxample.com')).toEqual([own]);
	});
});
