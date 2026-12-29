import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LOCALES = join(__dirname, '../../../../ui-core/i18n/assets/i18n');

type Texts = { [key: string]: string | Texts };

const taxTexts = (file: string): Texts =>
	(JSON.parse(readFileSync(join(LOCALES, file), 'utf8')) as { TAX_ENGINE: Texts }).TAX_ENGINE;

function keysOf(texts: Texts, prefix = 'TAX_ENGINE.'): string[] {
	return Object.entries(texts).flatMap(([key, value]) =>
		typeof value === 'string' ? [prefix + key] : keysOf(value, `${prefix}${key}.`)
	);
}

function textOf(texts: Texts, key: string): string {
	return key
		.split('.')
		.slice(1)
		.reduce<string | Texts>((node, part) => (node as Texts)[part], texts) as string;
}

/** The plugin's sources, without its specs. */
function sources(folder = __dirname): string {
	return readdirSync(folder, { withFileTypes: true })
		.map((entry) => {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) return sources(path);
			return /\.(ts|html)$/.test(entry.name) && !entry.name.endsWith('.spec.ts')
				? readFileSync(path, 'utf8')
				: '';
		})
		.join('\n');
}

/** The texts live in the app's locale files, where nothing else notices a missing or a forgotten key. */
describe('the TAX_ENGINE texts', () => {
	const english = keysOf(taxTexts('en.json'));
	const code = sources();
	const stated = new Set(code.match(/TAX_ENGINE\.[A-Z_]+\.[A-Z_]+/g));
	/** Keys the code completes with a value of the API (`TAX_ENGINE.MATCH.` + `COUNTRY`). */
	const families = new Set(code.match(/TAX_ENGINE\.[A-Z_]+\.(?=')/g));

	it('exist for every key the pages use', () => {
		expect([...stated].filter((key) => !english.includes(key))).toEqual([]);
		for (const family of families) {
			expect(english.filter((key) => key.startsWith(family)).length).toBeGreaterThan(0);
		}
	});

	it('are all used', () => {
		const used = (key: string) => stated.has(key) || [...families].some((family) => key.startsWith(family));
		expect(english.filter((key) => !used(key))).toEqual([]);
	});

	it.each(readdirSync(LOCALES).filter((file) => file.endsWith('.json')))(
		'are complete in %s, with the same placeholders',
		(file) => {
			const texts = taxTexts(file);
			expect(keysOf(texts).sort()).toEqual([...english].sort());
			const placeholders = (text: string) => (text.match(/\{\{ \w+ \}\}/g) ?? []).sort();
			for (const key of english) {
				expect([key, placeholders(textOf(texts, key))]).toEqual([
					key,
					placeholders(textOf(taxTexts('en.json'), key))
				]);
			}
		}
	);
});
