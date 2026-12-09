import type { ApiQuerySchema } from '../../api/query-schema';
import { collectDeclaredInputParityViolations, generateGraphqlInputs } from './index';

/** A resource whose GraphQL inputs nothing declares yet. */
const ROLE_SCHEMA: ApiQuerySchema = {
	resource: 'role',
	filterable: ['id', 'name'],
	sortable: ['name'],
	defaultSort: ['-createdAt', '-id'],
	kinds: { id: 'ID', name: 'STRING' }
};

/** A resource whose GraphQL list already declares its inputs by hand. */
const PARTY_SCHEMA: ApiQuerySchema = {
	resource: 'party',
	filterable: ['id', 'name', 'kind'],
	sortable: ['createdAt', 'name'],
	defaultSort: ['-createdAt', '-id'],
	kinds: { id: 'ID', name: 'STRING', kind: 'ENUM' },
	graphqlInputsDeclaredIn: 'packages/core/src/lib/party/schema/party.type.gql'
};

/** The hand-written inputs of the party list, as its SDL file declares them. */
function partySdl(filterFields: string, sortValues = 'createdAt\n\tname'): string {
	return `
enum PartyKind {
	PERSON
	COMPANY
}

input PartyKindFilter {
	eq: PartyKind
	ne: PartyKind
	in: [PartyKind!]
	nin: [PartyKind!]
	isNull: Boolean
}

enum PartySortField {
	${sortValues}
}

input PartyFilter {
	${filterFields}
	and: [PartyFilter!]
	or: [PartyFilter!]
	not: PartyFilter
}
`;
}

const PARTY_FILTER_FIELDS = 'id: IDFilter\n\tname: StringFilter\n\tkind: PartyKindFilter';

describe('generateGraphqlInputs', () => {
	it('generates the filter, sort and pagination inputs of a resource nothing declares yet', () => {
		const generated = generateGraphqlInputs([ROLE_SCHEMA]);

		expect(generated.files.map((file) => file.path)).toEqual([
			'packages/core/src/lib/graphql/schema/role.filter.gql',
			'packages/core/src/lib/graphql/schema/role.sort.gql',
			'packages/core/src/lib/graphql/schema/role.pagination.gql'
		]);
	});

	it('generates nothing for a resource whose own SDL declares its inputs, which would be declared twice', () => {
		const generated = generateGraphqlInputs([ROLE_SCHEMA, PARTY_SCHEMA]);

		expect(generated.files.map((file) => file.resource)).toEqual(['role', 'role', 'role']);
	});

	it('warns about a filterable field without a kind on a resource that declares its inputs by hand', () => {
		const unclassified: ApiQuerySchema = { ...PARTY_SCHEMA, kinds: { id: 'ID', kind: 'ENUM' } };

		expect(generateGraphqlInputs([unclassified]).warnings).toEqual([
			'"party.name" is filterable but declares no kind; it was generated as STRING.'
		]);
	});

	it('still refuses a resource that declares its inputs by hand when its schema contradicts itself', () => {
		const contradicting: ApiQuerySchema = { ...PARTY_SCHEMA, filterable: ['account.name'], expandable: [] };

		expect(() => generateGraphqlInputs([contradicting])).toThrow('do not match its declaration');
	});
});

describe('collectDeclaredInputParityViolations', () => {
	it('finds nothing when the declared inputs offer the schema fields with the inputs their kinds take', () => {
		expect(collectDeclaredInputParityViolations(PARTY_SCHEMA, partySdl(PARTY_FILTER_FIELDS))).toEqual([]);
	});

	it('names a filterable field the declared filter lacks, and a declared field the schema does not filter by', () => {
		const sdl = partySdl('id: IDFilter\n\tkind: PartyKindFilter\n\temail: StringFilter');

		expect(collectDeclaredInputParityViolations(PARTY_SCHEMA, sdl)).toEqual([
			{ aspect: 'filterable', missing: ['name'], unexpected: ['email'] }
		]);
	});

	it('names a sortable field the declared sort enum lacks, and a value the schema does not sort by', () => {
		const sdl = partySdl(PARTY_FILTER_FIELDS, 'createdAt\n\tupdatedAt');

		expect(collectDeclaredInputParityViolations(PARTY_SCHEMA, sdl)).toEqual([
			{ aspect: 'sortable', missing: ['name'], unexpected: ['updatedAt'] }
		]);
	});

	it('names a field declared with another input than its kind takes', () => {
		const sdl = partySdl('id: StringFilter\n\tname: StringFilter\n\tkind: PartyKindFilter');

		expect(collectDeclaredInputParityViolations(PARTY_SCHEMA, sdl)).toEqual([
			{ aspect: 'kinds', missing: ['id: IDFilter'], unexpected: ['id: StringFilter'] }
		]);
	});

	it('names an enum field whose declared input offers other operators than an enum takes', () => {
		const sdl = partySdl('id: IDFilter\n\tname: StringFilter\n\tkind: StringFilter');

		expect(collectDeclaredInputParityViolations(PARTY_SCHEMA, sdl)).toEqual([
			{ aspect: 'kinds', missing: ['kind: PartyKindFilter'], unexpected: ['kind: StringFilter'] }
		]);
	});
});
