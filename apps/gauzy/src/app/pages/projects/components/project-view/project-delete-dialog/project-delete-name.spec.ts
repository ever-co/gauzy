import { isSameName } from './project-delete-name';

describe('isSameName', () => {
	it('accepts the exact name, whatever spaces surround it', () => {
		expect(isSameName('Documentation Portal', 'Documentation Portal')).toBe(true);
		expect(isSameName('  Documentation Portal ', 'Documentation Portal')).toBe(true);
	});

	it('accepts a name stored with spaces that do not show', () => {
		expect(isSameName('Documentation Portal', 'Documentation  Portal ')).toBe(true);
	});

	it('accepts a name stored with characters that take no room', () => {
		expect(isSameName('Documentation Portal', 'Documen\u200Btation\u2060 \uFEFFPor\u00ADtal')).toBe(true);
	});

	it('refuses another case, a part of the name and nothing', () => {
		expect(isSameName('documentation portal', 'Documentation Portal')).toBe(false);
		expect(isSameName('Documentation', 'Documentation Portal')).toBe(false);
		expect(isSameName('', 'Documentation Portal')).toBe(false);
	});

	it('never matches a project without a name', () => {
		expect(isSameName('', '')).toBe(false);
		expect(isSameName('', null)).toBe(false);
		expect(isSameName('', '\u200B')).toBe(false);
	});
});
