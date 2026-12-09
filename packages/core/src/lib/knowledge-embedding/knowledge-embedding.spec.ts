import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { DocsPermanentError, DocsTransientError, isTransientError } from './index';

/**
 * The knowledge-embedding seam was lifted out of the documents plugin. It must load with no plugin present and read
 * no environment variable: each consumer passes its own settings in, so core never depends on one of them.
 */
describe('knowledge-embedding seam', () => {
	const sourceFiles = readdirSync(__dirname).filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'));

	it('loads and classifies pipeline errors without any plugin', () => {
		const wrapped = { message: 'provider call failed', cause: new DocsTransientError('socket hang up') };

		expect(isTransientError(wrapped)).toBe(true);
		expect(isTransientError(new DocsPermanentError('corrupt file'))).toBe(false);
		expect(isTransientError({ status: 429 })).toBe(true);
	});

	it.each(sourceFiles)('%s imports no plugin and reads no environment variable', (name) => {
		const source = readFileSync(join(__dirname, name), 'utf8');

		expect(source).not.toMatch(/@gauzy\/plugin/);
		expect(source).not.toMatch(/process\.env/);
	});
});
