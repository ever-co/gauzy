import { clientLinkingOf, clientNameKey, HubstaffClientLinking } from './hubstaff-client-linking';

describe('clientNameKey', () => {
	it.each([
		['Northwind Ltd', 'northwind ltd'],
		['  NORTHWIND    ltd ', 'northwind ltd'],
		['Northwind\u00a0Ltd', 'northwind ltd'],
		['Northwind\tLtd', 'northwind ltd'],
		['\uff2e\uff4f\uff52\uff54\uff48 Ltd', 'north ltd'],
		['STRASSE', 'strasse'],
		['Straße', 'strasse'],
		['STRAẞE', 'strasse'],
		['straẞe', 'strasse'],
		['Café Noir', 'café noir'],
		['Cafe\u0301 Noir', 'café noir']
	])('keys %j as %j', (name, key) => {
		expect(clientNameKey(name)).toBe(key);
	});

	it('tells apart names that differ in more than case and spaces', () => {
		expect(clientNameKey('Northwind Ltd')).not.toBe(clientNameKey('Northwind Ltd.'));
		expect(clientNameKey('Cafe Noir')).not.toBe(clientNameKey('Café Noir'));
		expect(clientNameKey('NorthwindLtd')).not.toBe(clientNameKey('Northwind Ltd'));
	});

	it.each([[''], ['   '], [null], [undefined]])('gives %j the empty key', (name) => {
		expect(clientNameKey(name)).toBe('');
	});
});

describe('clientLinkingOf', () => {
	it.each([
		[{ linkClientsByName: false, linkClientsConfirmedAt: null }, HubstaffClientLinking.CREATE],
		[
			{ linkClientsByName: false, linkClientsConfirmedAt: new Date('2026-12-01T00:00:00Z') },
			HubstaffClientLinking.CREATE
		],
		[{ linkClientsByName: true, linkClientsConfirmedAt: null }, HubstaffClientLinking.HOLD],
		[{ linkClientsByName: true }, HubstaffClientLinking.HOLD],
		[
			{ linkClientsByName: true, linkClientsConfirmedAt: new Date('2026-12-01T00:00:00Z') },
			HubstaffClientLinking.BY_NAME
		]
	])('treats new clients of a connection with %j as %s', (state, linking) => {
		expect(clientLinkingOf(state)).toBe(linking);
	});
});
