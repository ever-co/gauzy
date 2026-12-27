import { TERMS_NOTICE_NOT_BEFORE, termsApplyFrom } from './terms-notice';

describe('termsApplyFrom', () => {
	const TERMS = { documentId: 'tos:gauzy', version: '1.2.0' };

	it('has 20 January 2027 as the first day of the Terms 1.2.0', () => {
		expect(TERMS_NOTICE_NOT_BEFORE).toEqual({ 'tos:gauzy': { '1.2.0': '2027-01-20' } });
	});

	it.each([
		['long before that day', '2026-12-01T10:00:00.000Z', '2027-01-20'],
		['exactly 30 days before it', '2026-12-21T00:00:00.000Z', '2027-01-20'],
		['29 days before it', '2026-12-22T23:59:59.999Z', '2027-01-21'],
		['over the end of a month', '2027-01-31T08:00:00.000Z', '2027-03-02'],
		['a year later', '2028-02-10T08:00:00.000Z', '2028-03-11']
	])('is the later of that day and 30 days after it was first seen: %s', (_case, firstSeenAt, expected) => {
		expect(termsApplyFrom(TERMS, new Date(firstSeenAt))).toBe(expected);
	});

	it('is no day for another version or document', () => {
		const firstSeenAt = new Date('2027-02-01T00:00:00.000Z');

		expect(termsApplyFrom({ ...TERMS, version: '1.0.2' }, firstSeenAt)).toBeNull();
		expect(termsApplyFrom({ documentId: 'privacy:gauzy', version: '1.2.0' }, firstSeenAt)).toBeNull();
	});

	it('leaves the date it was given alone', () => {
		const firstSeenAt = new Date('2027-02-01T00:00:00.000Z');
		termsApplyFrom(TERMS, firstSeenAt);

		expect(firstSeenAt.toISOString()).toBe('2027-02-01T00:00:00.000Z');
	});
});
