import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);

import { getMetadataArgsStorage } from 'typeorm';
import { TIME_OFF_POLICIES_ENTITIES } from './time-off-policies-entities';
import { CORE_ENTITIES, CORE_STAND_IN } from './testing/core-stand-in';

/**
 * Every platform record the plugin's entities refer to is taken from `@gauzy/core` by a name that means its entity.
 *
 * The other specs stand in for the core entities, so a name that means something else in the real package passes them,
 * and the API then stops at boot: "Entity metadata for TimeOffPolicyAssignment#policy was not found". That happens where a
 * Nest module and an entity share a class name, because an export the package index names wins over the entity barrel.
 */

const CORE_SOURCE = join(__dirname, '../../../../core/src');

/** What the index of `@gauzy/core` exports by name: the exported name, and the class and file it comes from. */
function namedExports(): Map<string, { name: string; file: string }> {
	const index = readFileSync(join(CORE_SOURCE, 'index.ts'), 'utf8').replace(/\/\/.*$/gm, '');
	const found = new Map<string, { name: string; file: string }>();
	for (const [, names, file] of index.matchAll(/export \{([^}]*)\} from '([^']+)'/g)) {
		const specifiers = names.split(',').map((text) => text.trim());
		for (const specifier of specifiers.filter(Boolean)) {
			const [name, exportedAs = name] = specifier.split(/\s+as\s+/);
			found.set(exportedAs, { name, file });
		}
	}
	return found;
}

/** The names the plugin imports the platform's entities by, each with the table of the entity it stands for. */
function importedEntities(): Array<[string, string]> {
	const tables = getMetadataArgsStorage().tables;
	const own = new Set<unknown>(TIME_OFF_POLICIES_ENTITIES);
	const referred = new Set(
		getMetadataArgsStorage()
			.relations.filter((relation) => own.has(relation.target))
			.map((relation) => (relation.type as () => unknown)())
			.filter((type) => !own.has(type))
	);
	return Object.entries(CORE_STAND_IN)
		.filter(([, value]) => referred.has(value))
		.map(([name, value]) => [name, String(tables.find((table) => table.target === value)?.name)]);
}

describe('the platform entities the time-off policies entities refer to', () => {
	const exportsByName = namedExports();
	const barrel = readFileSync(join(CORE_SOURCE, 'lib/core/entities/internal.ts'), 'utf8');
	const entityFiles = [...barrel.matchAll(/export \* from '([^']+\.entity)'/g)].map(([, file]) =>
		join(CORE_SOURCE, 'lib/core/entities', `${file}.ts`)
	);

	it('are all found', () => {
		expect(importedEntities()).toHaveLength(CORE_ENTITIES.length);
	});

	it.each(importedEntities())('%s is the entity of the table %s', (name, table) => {
		const named = exportsByName.get(name);
		const declaration = new RegExp(`export class ${named?.name ?? name}\\b`);
		const candidates = named ? [join(CORE_SOURCE, `${named.file}.ts`)] : entityFiles;
		const declaring = candidates
			.filter((file) => existsSync(file))
			.map((file) => readFileSync(file, 'utf8'))
			.filter((source) => declaration.test(source));

		expect(declaring.map((source) => /@MultiORMEntity\('([^']+)'/.exec(source)?.[1])).toEqual([table]);
	});
});
