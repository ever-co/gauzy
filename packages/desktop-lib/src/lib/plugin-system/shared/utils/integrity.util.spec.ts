import { createHash } from 'node:crypto';
import { IntegrityCheck } from './integrity.util';

const FILE = Buffer.from('plugin archive');
const hashOf = (algorithm: string, data: Buffer = FILE) =>
	`${algorithm}-${createHash(algorithm).update(data).digest('base64')}`;

function check(integrity: string | null | undefined, data: Buffer = FILE): IntegrityCheck {
	const integrityCheck = new IntegrityCheck(integrity);
	integrityCheck.update(data.subarray(0, 4));
	integrityCheck.update(data.subarray(4));
	return integrityCheck;
}

describe('IntegrityCheck', () => {
	it.each(['sha256', 'sha384', 'sha512'])('accepts the published bytes and refuses others (%s)', (algorithm) => {
		expect(() => check(hashOf(algorithm)).verify()).not.toThrow();
		expect(() => check(hashOf(algorithm), Buffer.from('other archive')).verify()).toThrow(/integrity/);
	});

	it('accepts any of several hashes of the strongest algorithm, and does not fall back to a weaker one', () => {
		const other = Buffer.from('other archive');

		expect(() => check(`${hashOf('sha384', other)} ${hashOf('sha384')}`).verify()).not.toThrow();
		expect(() => check(`${hashOf('sha256')} ${hashOf('sha512', other)}`).verify()).toThrow(/integrity/);
	});

	it('reads a hash written without padding or with options', () => {
		const published = hashOf('sha256');

		expect(() => check(published.replace(/=+$/, '')).verify()).not.toThrow();
		expect(() => check(`${published}?ct=application/zip`).verify()).not.toThrow();
	});

	it.each([[undefined], [null], [''], ['   '], ['md5-abc'], ['0a1b2c']])('compares nothing for %p', (integrity) => {
		const integrityCheck = check(integrity);

		expect(integrityCheck.isEnforced).toBe(false);
		expect(() => integrityCheck.verify()).not.toThrow();
	});
});
