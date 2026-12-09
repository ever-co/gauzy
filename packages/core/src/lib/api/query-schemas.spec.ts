import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parse } from 'graphql';
import {
	collectDeclaredInputParityViolations,
	declaredInputTypeNames,
	declaresGraphqlInputsByHand,
	generateGraphqlInputs
} from '../graphql/codegen';
import { CORE_RECORD_TYPES } from '../record-type/core-record-types';
import { ApiQuerySchema, isApiQuerySchema } from './query-schema';
import { collectCoreApiQuerySchemas } from './query-schema.registry';
import { taskQuerySchema } from '../tasks/task.query-schema';

// The record types read the comment permissions of these two modules, whose policies load their services.
jest.mock('../organization-contact/organization-contact.service', () => ({ OrganizationContactService: class {} }));
jest.mock('../tasks/task.service', () => ({ TaskService: class {} }));

const CORE_LIB = resolve(__dirname, '..');
const WORKSPACE_ROOT = resolve(__dirname, '../../../../..');
const QUERY_SCHEMA_SUFFIX = '.query-schema.ts';

/** Every file of the core library, as paths from the library root. */
const CORE_FILES: string[] = readdirSync(CORE_LIB, { recursive: true, encoding: 'utf8' });

/** Whether a path is a `.gql` file of a `schema` directory, which the GraphQL module loads. */
function isLoadedSdlFile(file: string): boolean {
	const segments = file.split(/[\\/]/);
	const directory = segments[segments.length - 2];
	return directory === 'schema' && file.endsWith('.gql');
}

/** The names of every type the SDL files the GraphQL module loads declare. */
function declaredSdlTypeNames(): Set<string> {
	const names = new Set<string>();
	for (const file of CORE_FILES.filter(isLoadedSdlFile)) {
		for (const definition of parse(readFileSync(join(CORE_LIB, file), 'utf8')).definitions) {
			if ('name' in definition && definition.name) {
				names.add(definition.name.value);
			}
		}
	}
	return names;
}

const coreSchemas = collectCoreApiQuerySchemas();
const declaredByHand = coreSchemas.filter(declaresGraphqlInputsByHand);
const generated = coreSchemas.filter((schema) => !declaresGraphqlInputsByHand(schema));

describe('the core query schemas', () => {
	it('lists every query schema file of the core in the barrel the protocol and the generator read', async () => {
		const files = CORE_FILES.filter((file) => file.endsWith(QUERY_SCHEMA_SUFFIX));
		const unlisted: string[] = [];
		for (const file of files) {
			const exported = Object.values(await import(join(CORE_LIB, file))).filter(isApiQuerySchema);
			const missing = exported.filter((schema) => !coreSchemas.includes(schema));
			unlisted.push(...missing.map((schema) => `${file}: ${schema.resource}`));
		}

		expect(files.length).toBeGreaterThan(0);
		expect(unlisted).toEqual([]);
	});

	it('declares the task and contact lists', () => {
		expect(coreSchemas.map((schema) => schema.resource)).toEqual(
			expect.arrayContaining(['task', 'organizationContact'])
		);
	});

	it('generates the GraphQL inputs of every schema, with a kind for every filterable field', () => {
		const inputs = generateGraphqlInputs(coreSchemas);

		expect(inputs.warnings).toEqual([]);
		expect(inputs.files.map((file) => file.resource)).toEqual(
			generated.flatMap((schema) => [schema.resource, schema.resource, schema.resource])
		);
	});

	it('fails on a hand-written schema that leaves a filterable field without a kind', () => {
		const kinds = Object.entries(taskQuerySchema.kinds ?? {}).filter(([field]) => field !== 'title');
		const untitled: ApiQuerySchema = { ...taskQuerySchema, kinds: Object.fromEntries(kinds) };

		expect(generateGraphqlInputs([untitled]).warnings).toEqual([
			'"task.title" is filterable but declares no kind; it was generated as STRING.'
		]);
	});

	it('generates no input type the loaded SDL already declares', () => {
		const declared = declaredSdlTypeNames();
		const collisions = generated.flatMap(declaredInputTypeNames).filter((name) => declared.has(name));

		expect(collisions).toEqual([]);
	});

	it.each(declaredByHand.map((schema): [string, ApiQuerySchema] => [schema.resource, schema]))(
		'holds the hand-written GraphQL inputs of %s to its fields',
		(_resource, schema) => {
			const sdl = readFileSync(join(WORKSPACE_ROOT, String(schema.graphqlInputsDeclaredIn)), 'utf8');

			expect(collectDeclaredInputParityViolations(schema, sdl)).toEqual([]);
		}
	);

	it('gives every record type that names a query schema one the core declares', () => {
		const resources = coreSchemas.map((schema) => schema.resource);
		const named = CORE_RECORD_TYPES.filter((type) => type.querySchema !== undefined);
		const unknown = named.filter((type) => !resources.includes(String(type.querySchema)));

		expect(named.map((type) => type.key)).toEqual(expect.arrayContaining(['Task', 'OrganizationContact']));
		expect(unknown).toEqual([]);
	});
});
