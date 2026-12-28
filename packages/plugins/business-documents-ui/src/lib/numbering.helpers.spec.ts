import { ISequence, SequenceResetPolicy } from '@gauzy/contracts';
import {
	changesOf,
	configurationOf,
	formatNumber,
	isRestartDue,
	nextValueOf,
	refusalOf,
	withKeyPrefix
} from './numbering.helpers';

const { NEVER, YEARLY, MONTHLY, DAILY } = SequenceResetPolicy;

const series = (overrides: Partial<ISequence> = {}): ISequence => ({
	id: 'series-1',
	key: 'ORDER',
	prefix: 'SO-',
	padding: 6,
	nextValue: 57,
	step: 1,
	resetPolicy: NEVER,
	isActive: true,
	...overrides
});

describe('formatNumber', () => {
	it.each([
		['SO-', 6, 57, 'SO-000057'],
		['SO-', 2, 12345, 'SO-12345'],
		[undefined, 0, 7, '7'],
		['', 3, 7, '007']
	])('prefix %p, %p digits, value %p gives %p, as the API does', (prefix, padding, value, expected) => {
		expect(formatNumber({ prefix, padding }, value)).toBe(expected);
	});

	it('stays short for a series stored with more digits than it shows, and says that zeros are left out', () => {
		const shown = '7'.padStart(64, '0');
		expect(formatNumber({ prefix: 'SO-', padding: 64 }, 7)).toBe(`SO-${shown}`);
		expect(formatNumber({ prefix: 'SO-', padding: 65 }, 7)).toBe(`SO-…${shown}`);
		expect(formatNumber({ prefix: 'SO-', padding: 2_000_000_000 }, 7)).toBe(`SO-…${shown}`);
	});
});

describe('isRestartDue and nextValueOf', () => {
	const at = new Date('2026-12-28T09:30:00.000Z');

	it.each([
		[YEARLY, '2025-12-31T23:59:59.000Z', true],
		[YEARLY, '2026-01-01T00:00:00.000Z', false],
		[MONTHLY, '2026-11-30T23:59:59.000Z', true],
		[MONTHLY, '2026-12-01T00:00:00.000Z', false],
		[DAILY, '2026-12-27T23:59:59.000Z', true],
		[DAILY, '2026-12-28T00:00:00.000Z', false],
		[NEVER, '2001-01-01T00:00:00.000Z', false]
	])('%s, last restarted %s: due is %p', (resetPolicy, lastResetAt, due) => {
		const row = series({ resetPolicy, lastResetAt: lastResetAt as unknown as Date });
		expect(isRestartDue(row, at)).toBe(due);
		expect(nextValueOf(row, at)).toBe(due ? 1 : 57);
	});

	it('keeps the counter of a series that recorded no period yet', () => {
		expect(nextValueOf(series({ resetPolicy: YEARLY }), at)).toBe(57);
	});
});

describe('changesOf', () => {
	it('states only what was changed', () => {
		const row = series({ description: undefined, isActive: undefined });
		expect(changesOf(row, configurationOf(row))).toEqual({});
		expect(changesOf(row, { ...configurationOf(row), prefix: '', step: 5, isActive: false })).toEqual({
			prefix: '',
			step: 5,
			isActive: false
		});
	});
});

describe('withKeyPrefix', () => {
	const all = [series({ key: 'INVOICE@2026-' }), series({ key: 'ORDER' }), series({ key: 'PURCHASE_ORDER' })];

	it('matches the start of the key only, in any case', () => {
		expect(withKeyPrefix(all, ' ord ').map(({ key }) => key)).toEqual(['ORDER']);
		expect(withKeyPrefix(all, 'invoice@').map(({ key }) => key)).toEqual(['INVOICE@2026-']);
		expect(withKeyPrefix(all, '')).toHaveLength(3);
	});
});

describe('refusalOf', () => {
	const refused = (message: unknown, status = 400) => ({ status, error: { message } });

	it('gives the reason in the words of the API, without its code', () => {
		expect(refusalOf(refused("PRECONDITION_REQUIRED: the series 'ORDER' has no gaps."))).toBe(
			"the series 'ORDER' has no gaps."
		);
		expect(refusalOf(refused(['step must not be less than 1', 'padding must be an integer number']))).toBe(
			'step must not be less than 1 padding must be an integer number'
		);
		expect(refusalOf(refused('Series: not one of yours'))).toBe('Series: not one of yours');
	});

	it('is null when the API failed or gave no reason', () => {
		expect(refusalOf(refused('Internal server error', 500))).toBeNull();
		expect(refusalOf({ status: 0, error: new Event('error') })).toBeNull();
		expect(refusalOf(refused(undefined))).toBeNull();
		expect(refusalOf(undefined)).toBeNull();
	});
});
