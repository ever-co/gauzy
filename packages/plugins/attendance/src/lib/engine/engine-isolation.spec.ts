/** The engine is arithmetic alone: no database, no service of the platform, no clock of its own. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCES = readdirSync(__dirname).filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'));

function sourceOf(name: string): string {
	return readFileSync(join(__dirname, name), 'utf8');
}

describe('attendance engine sources', () => {
	it('import the contracts, the zone rules and one another, and nothing else', () => {
		const imported = SOURCES.flatMap((name) =>
			[...sourceOf(name).matchAll(/from '([^']+)'/g)].map(([, specifier]) => specifier)
		);
		const outside = imported.filter((specifier) => !specifier.startsWith('./'));

		expect(SOURCES).toContain('attendance-day.engine.ts');
		expect([...new Set(outside)].sort()).toEqual(['@gauzy/contracts', 'moment-timezone']);
	});

	it('never read the time of now', () => {
		const readers = SOURCES.filter((name) =>
			/Date\.now\(|new Date\(\)|moment\(\)|moment\.utc\(\)/.test(sourceOf(name))
		);

		expect(readers).toEqual([]);
	});
});
