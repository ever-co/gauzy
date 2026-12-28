import { DocsPermanentError } from '../errors';
import { parseXml } from './office-xml.util';

/** The pattern the attributes were read with before, for comparison on short tags only. */
function previousAttributes(tag: string): Record<string, string> {
	const attributes: Record<string, string> = {};
	for (const match of tag.matchAll(/([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
		attributes[match[1]] = match[3] ?? match[4] ?? '';
	}
	return attributes;
}

const attributesOf = (tag: string) => parseXml(`<${tag}/>`).children[0].attributes;

/** A deterministic generator, so a failure names a tag that can be replayed. */
function generator(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
}

describe('parseXml: the attributes of a tag', () => {
	it.each([
		['one long name with no value', `a ${'x'.repeat(100_000)}`],
		['a long run of white space', `a x${' '.repeat(200_000)}y`],
		['many names with no value', `a ${'x '.repeat(100_000)}`],
		['many equals signs', `a ${'= '.repeat(100_000)}`]
	])(
		'reads a tag with %s in time that follows its length',
		(_case, tag) => {
			const startedAt = Date.now();

			expect(attributesOf(tag)).toEqual({});
			expect(Date.now() - startedAt).toBeLessThan(5_000);
		},
		600_000
	);

	it('refuses an element with more attributes than any document has', () => {
		const names = Array.from({ length: 10_001 }, (_, index) => `a${index}="1"`);

		expect(() => attributesOf(`a ${names.join(' ')}`)).toThrow(DocsPermanentError);
		expect(Object.keys(attributesOf(`a ${names.slice(1).join(' ')}`))).toHaveLength(10_000);
	});

	it('CONTROL: reads the forms an office suite writes', () => {
		expect(attributesOf(`p:sldId id="256" r:id='rId2'`)).toEqual({ id: '256', 'r:id': 'rId2' });
		expect(attributesOf('a x = "1"\n\ty="a &amp; b = c" z=""')).toEqual({ x: '1', y: 'a & b = c', z: '' });
		expect(attributesOf('a')).toEqual({});
	});

	it('CONTROL: reads generated tags as the previous pattern did', () => {
		const next = generator(20_261_228);
		const pieces = ['x', 'yz', ':', '=', '=', '"', '"', "'", ' ', '/', '1'];

		for (let round = 0; round < 5_000; round++) {
			const length = 1 + Math.floor(next() * 24);
			const body = Array.from({ length }, () => pieces[Math.floor(next() * pieces.length)]).join('');
			const isOneTag = (body.match(/"/g) ?? []).length % 2 === 0 && !body.includes("'") && !body.endsWith('/');
			if (!isOneTag) {
				continue;
			}
			expect({ body, attributes: attributesOf(`a ${body}`) }).toEqual({
				body,
				attributes: previousAttributes(`a ${body}`.trim())
			});
		}
	});
});
