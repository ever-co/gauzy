import { PermissionsEnum } from '@gauzy/contracts';
import { ORDER_RETURN_STATUSES, RESOLUTION_STATUSES } from '../models/returns.model';
import { claim, exchange } from '../testing/returns-fixtures';
import { claimActions, exchangeActions, exchangeBlockerKey, returnActions } from './case-actions';

jest.mock('@gauzy/ui-core/core', () => ({ Store: class Store {} }));

const everything = () => true;
const only =
	(...held: string[]) =>
	(permission: PermissionsEnum) =>
		held.includes(permission);

describe('What may be done with a return', () => {
	it('follows its state', () => {
		const offered = Object.fromEntries(
			ORDER_RETURN_STATUSES.map((status) => [status, returnActions({ status }, everything)])
		);
		expect(offered).toEqual({
			OPEN: ['approve', 'reject', 'cancel'],
			REQUESTED: ['approve', 'reject', 'cancel'],
			APPROVED: ['receive', 'shipping', 'reject', 'cancel'],
			PARTIALLY_RECEIVED: ['receive', 'refund', 'close'],
			RECEIVED: ['refund', 'close'],
			CLOSED: ['refund'],
			REJECTED: [],
			CANCELED: []
		});
	});

	it.each([
		['RETURNS_APPROVE', 'REQUESTED', ['approve']],
		['RETURNS_REJECT', 'REQUESTED', ['reject']],
		['RETURNS_CREATE', 'REQUESTED', ['cancel']],
		['RETURNS_RECEIVE', 'REQUESTED', []],
		['RETURNS_RECEIVE', 'APPROVED', ['receive']],
		['RETURNS_CREATE', 'APPROVED', ['shipping', 'cancel']],
		['RETURNS_VIEW', 'APPROVED', []]
	] as const)('asks for its own permission: %s on %s → %j', (permission, status, expected) => {
		expect(returnActions({ status }, only(permission))).toEqual(expected);
	});

	it('offers a refund only with the permission to approve refunds too', () => {
		expect(returnActions({ status: 'RECEIVED' }, only('RETURNS_RECEIVE'))).toEqual(['close']);
		expect(returnActions({ status: 'RECEIVED' }, only('RETURNS_RECEIVE', 'REFUNDS_APPROVE'))).toEqual([
			'refund',
			'close'
		]);
	});
});

describe('What may be done with a claim or an exchange', () => {
	it('follows its state', () => {
		const expected = {
			OPEN: ['approve', 'reject', 'cancel'],
			REQUESTED: ['approve', 'reject', 'cancel'],
			APPROVED: ['close', 'reject', 'cancel'],
			CLOSED: [],
			REJECTED: [],
			CANCELED: []
		};
		const claims = RESOLUTION_STATUSES.map((status) => [status, claimActions(claim({ status }), everything)]);
		const exchanges = RESOLUTION_STATUSES.map((status) => [status, exchangeActions({ status }, everything)]);
		expect(Object.fromEntries(claims)).toEqual(expected);
		expect(Object.fromEntries(exchanges)).toEqual(expected);
	});

	it('asks for its own permission', () => {
		const replace = claim({ type: 'REPLACE' });
		expect(claimActions(replace, only('CLAIMS_RESOLVE'))).toEqual(['approve', 'reject']);
		expect(claimActions(replace, only('CLAIMS_CREATE'))).toEqual(['cancel']);
		expect(claimActions(replace, only('EXCHANGES_RESOLVE', 'RETURNS_APPROVE'))).toEqual([]);
		expect(exchangeActions(exchange(), only('EXCHANGES_RESOLVE'))).toEqual(['approve', 'reject']);
		expect(exchangeActions(exchange(), only('EXCHANGES_CREATE'))).toEqual(['cancel']);
	});

	it('approves a claim for money back only with the permission to approve refunds', () => {
		expect(claimActions(claim(), only('CLAIMS_RESOLVE'))).toEqual(['reject']);
		expect(claimActions(claim(), only('CLAIMS_RESOLVE', 'REFUNDS_APPROVE'))).toEqual(['approve', 'reject']);
	});

	it('offers to finish the refund of an approved claim that was never confirmed', () => {
		const unfinished = claim({ status: 'APPROVED', metadata: { refundDecisionKey: 'key-1' } });
		expect(claimActions(unfinished, everything)).toEqual(['approve', 'close', 'reject', 'cancel']);
		expect(claimActions(claim({ status: 'APPROVED' }), everything)).not.toContain('approve');
	});

	it('says what an exchange still needs before it can be approved', () => {
		expect(exchangeBlockerKey(exchange())).toBeNull();
		expect(exchangeBlockerKey(exchange({ lines: [] }))).toBe('RETURNS.EXCHANGES.NEEDS_ITEMS');
		expect(exchangeBlockerKey(exchange({ returnId: null }))).toBe('RETURNS.EXCHANGES.NEEDS_RETURN');
	});
});
