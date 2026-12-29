import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * What the plugin hands the platform. Read from its source, as `plugin-entity-registration.spec.ts` does: loading the
 * class pulls in the entities, whose MikroORM repositories have no base class under jest.
 */
describe('DocsPlugin contributions', () => {
	const source = readFileSync(join(__dirname, 'docs.plugin.ts'), 'utf8');
	const decorator = source.slice(source.indexOf('@Plugin({'), source.indexOf('export class DocsPlugin'));

	it.each([
		['migrations', /^\tmigrations: \[\.\.\.DOCS_MIGRATIONS\],$/m],
		['permissions', /^\tpermissions: DOCS_PERMISSION_CONTRIBUTIONS,$/m],
		['settings', /^\tsettings: DOCS_SETTING_CONTRIBUTIONS,$/m]
	])('declares the %s of its own list', (_name, declaration) => {
		expect(decorator).toMatch(declaration);
	});
});
