/**
 * The item master over GraphQL, against its REST routes: the resolvers, the controllers, the pipes and the document are
 * the real ones, and only the services are stubs, which is what makes "the same call" visible.
 */
import { BadRequestException, PipeTransform } from '@nestjs/common';
import { PIPES_METADATA } from '@nestjs/common/constants';
import {
	FieldDefinitionNode,
	InputObjectTypeDefinitionNode,
	ObjectTypeDefinitionNode,
	ObjectTypeExtensionNode,
	TypeNode
} from 'graphql';
import { PERMISSIONS_METADATA } from '@gauzy/constants';
import { IDEMPOTENT_METADATA_KEY } from '@gauzy/core';
import { BrandController } from '../../brand/brand.controller';
import { ItemAttributeController } from '../../item-attribute/item-attribute.controller';
import { ItemAttributeValueController } from '../../item-attribute-value/item-attribute-value.controller';
import { ItemAttributeKind } from '../../item-master.types';
import { ItemVariantAttributeController } from '../../item-variant-attribute/item-variant-attribute.controller';
import { ManufacturerController } from '../../manufacturer/manufacturer.controller';
import { schemaExtensions } from '../schema-extensions';
import { BrandResolver } from './brand.resolver';
import { ItemAttributeResolver } from './item-attribute.resolver';
import { ItemAttributeValueResolver } from './item-attribute-value.resolver';
import { ItemVariantAttributeResolver } from './item-variant-attribute.resolver';
import { ManufacturerResolver } from './manufacturer.resolver';

type Class = new (...args: any[]) => any;
type Stub = Record<string, jest.Mock>;

const ID = '00000000-0000-4000-8000-000000000001';
const ATTRIBUTE = '00000000-0000-4000-8000-000000000002';
const ROW = { id: ID };

/** A service whose every method answers one row, and remembers what it was asked. */
function serviceStub(): Stub {
	const methods: Record<string, jest.Mock> = {};
	return new Proxy(methods, {
		get: (target, name: string) => (target[name] ??= jest.fn().mockResolvedValue(ROW))
	});
}

/** What a service was asked, method by method. */
function callsOf(service: Stub): Array<[string, unknown[][]]> {
	return Object.keys(service).map((method) => [method, service[method].mock.calls]);
}

interface IResource {
	name: string;
	controller: Class;
	resolver: Class;
	/** The fields beyond the five writes every resource has, by the route handler each one mirrors. */
	actions?: Record<string, string>;
	/** Whether the routes and fields name the attribute first. */
	ofAttribute?: boolean;
}

const RESOURCES: IResource[] = [
	{ name: 'Brand', controller: BrandController, resolver: BrandResolver },
	{ name: 'Manufacturer', controller: ManufacturerController, resolver: ManufacturerResolver },
	{
		name: 'ItemAttribute',
		controller: ItemAttributeController,
		resolver: ItemAttributeResolver,
		actions: { linkOptionGroup: 'linkOptionGroup', unlinkOptionGroup: 'unlinkOptionGroup' }
	},
	{
		name: 'ItemAttributeValue',
		controller: ItemAttributeValueController,
		resolver: ItemAttributeValueResolver,
		ofAttribute: true
	},
	{
		name: 'ItemVariantAttribute',
		controller: ItemVariantAttributeController,
		resolver: ItemVariantAttributeResolver,
		actions: { setItemVariantAttributes: 'setValues' }
	}
];

/** Every mutation of the resources, with the handler of the route it mirrors and the arguments both take. */
const WRITES = RESOURCES.flatMap(({ name, controller, resolver, actions = {}, ofAttribute }) => {
	const first = ofAttribute ? [ATTRIBUTE] : [];
	const input = { values: [] };
	const fields: Array<[string, string, unknown[]]> = [
		[`create${name}`, 'create', [...first, input]],
		[`update${name}`, 'update', [...first, ID, input]],
		[`delete${name}`, 'delete', [...first, ID]],
		[`softDelete${name}`, 'softRemove', [...first, ID]],
		[`recover${name}`, 'softRecover', [...first, ID]],
		...Object.entries(actions).map(([field, route]): [string, string, unknown[]] => [
			field,
			route,
			[ATTRIBUTE, route === 'setValues' ? input : ID]
		])
	];
	return fields.map(([field, route, args]) => ({ field, route, args, controller, resolver }));
});

function definitionOf<T>(kind: string, name: string): T | undefined {
	return schemaExtensions.definitions.find(
		(definition: any) => definition.kind === kind && definition.name.value === name
	) as T | undefined;
}

function rootField(root: string, field: string): FieldDefinitionNode | undefined {
	return definitionOf<ObjectTypeExtensionNode>('ObjectTypeExtension', root)?.fields?.find(
		({ name }) => name.value === field
	);
}

function namedType(type: TypeNode): string {
	return type.kind === 'NamedType' ? type.name.value : namedType(type.type);
}

/** The value a resolver method receives for an argument, once the pipes it declares ran on it. */
async function piped(resolver: Class, method: string, index: number, value: unknown): Promise<any> {
	const handler = resolver.prototype[method];
	const pipes: PipeTransform[] = Reflect.getMetadata(PIPES_METADATA, handler) ?? [];
	const metatype = Reflect.getMetadata('design:paramtypes', resolver.prototype, method)[index];

	for (const pipe of pipes) {
		value = await pipe.transform(value, { type: 'body', metatype, data: 'input' });
	}
	return value;
}

describe('the writes of the item master over GraphQL', () => {
	it.each(WRITES)('$field does what the route does', async ({ field, route, args, controller, resolver }) => {
		const rest = [serviceStub(), serviceStub()];
		const graphql = [serviceStub(), serviceStub()];

		await new controller(...rest)[route](...args);
		await new resolver(...graphql)[field](...args);

		expect(rest.flatMap(callsOf).length).toBeGreaterThan(0);
		expect(graphql.map(callsOf)).toEqual(rest.map(callsOf));
	});

	it.each(WRITES)('$field asks for the permission of the route', ({ field, route, controller, resolver }) => {
		const permissions = Reflect.getMetadata(PERMISSIONS_METADATA, controller.prototype[route]);

		expect(permissions).toHaveLength(1);
		expect(Reflect.getMetadata(PERMISSIONS_METADATA, resolver.prototype[field])).toEqual(permissions);
	});

	it.each(WRITES.filter(({ route }) => route === 'create'))(
		'$field is safe to send again under the scope of the route',
		({ field, route, controller, resolver }) => {
			const { scope, resourceType } = Reflect.getMetadata(IDEMPOTENT_METADATA_KEY, controller.prototype[route]);

			expect(Reflect.getMetadata(IDEMPOTENT_METADATA_KEY, resolver.prototype[field])).toMatchObject({
				scope,
				resourceType
			});
		}
	);

	it.each(WRITES)('$field is declared with the arguments its method takes', ({ field, args }) => {
		const declared = rootField('Mutation', field);

		expect(declared?.arguments).toHaveLength(args.length);
	});

	it.each(WRITES.filter(({ field }) => /^(create|update|setItem)/.test(field)))(
		'$field takes an input of known members only',
		({ field, args, resolver }) => {
			const declared = rootField('Mutation', field).arguments.find(({ name }) => name.value === 'input');
			const input = definitionOf<InputObjectTypeDefinitionNode>(
				'InputObjectTypeDefinition',
				namedType(declared.type)
			);
			const dto = Reflect.getMetadata('design:paramtypes', resolver.prototype, field)[args.length - 1];
			const { getMetadataStorage } = jest.requireActual('class-validator');
			const members = getMetadataStorage()
				.getTargetValidationMetadatas(dto, '', false, false)
				.map(({ propertyName }: { propertyName: string }) => propertyName);

			expect(input.fields.map(({ name }) => name.value).filter((member) => !members.includes(member))).toEqual(
				[]
			);
		}
	);

	it('runs the rules of the DTO on an input', async () => {
		const brand = { code: 'ACM', name: 'Acme' };

		await expect(piped(BrandResolver, 'createBrand', 0, { ...brand, website: 'nowhere' })).rejects.toBeInstanceOf(
			BadRequestException
		);
		await expect(
			piped(BrandResolver, 'createBrand', 0, { ...brand, website: ' ', nickname: 'A' })
		).resolves.toEqual({
			...brand,
			website: null
		});
		await expect(
			piped(ItemVariantAttributeResolver, 'setItemVariantAttributes', 1, {
				values: [{ attributeId: ATTRIBUTE, numericValue: 0.0000001 }]
			})
		).rejects.toBeInstanceOf(BadRequestException);
	});

	it.each([0.000001, -9_000_000_000, 8_999_999_999.999999, 1.1, 0])('takes %d as a number', async (rangeMin) => {
		const stated = { code: 'WIDTH', name: 'Width', kind: ItemAttributeKind.RANGE, rangeMin };
		await expect(piped(ItemAttributeResolver, 'createItemAttribute', 0, stated)).resolves.toMatchObject({
			rangeMin
		});
	});

	it.each([0.0000001, 1.2345678, 9_000_000_000.5, 1e21, NaN, Infinity, 'two', '', '1e3', true, [1]])(
		'refuses %p as a number',
		async (rangeMin) => {
			const stated = { code: 'WIDTH', name: 'Width', kind: ItemAttributeKind.RANGE, rangeMin };
			const refusal = await piped(ItemAttributeResolver, 'createItemAttribute', 0, stated).catch(
				(error) => error
			);

			expect(refusal).toBeInstanceOf(BadRequestException);
			expect(JSON.stringify(refusal.getResponse())).toContain('rangeMin must be a number');
		}
	);

	it('takes a decimal as text or as a number', async () => {
		const values = [
			{ attributeId: ATTRIBUTE, numericValue: '0.500000' },
			{ attributeId: ATTRIBUTE, numericValue: 0.5 }
		];
		const written = await piped(ItemVariantAttributeResolver, 'setItemVariantAttributes', 1, { values });
		expect(written.values.map(({ numericValue }) => numericValue)).toEqual([0.5, 0.5]);

		const width = { code: 'WIDTH', name: 'Width', kind: ItemAttributeKind.RANGE, rangeMin: '-0.5' };
		await expect(
			piped(ItemAttributeResolver, 'createItemAttribute', 0, { ...width, rangeMax: '2' })
		).resolves.toMatchObject({ rangeMin: -0.5, rangeMax: 2 });
	});
});

describe('the reads of the item master over GraphQL', () => {
	const PAGE = { items: [ROW], total: 5 };

	it.each([
		['brands', BrandResolver, [{ code: 'ACM' }, 'fr', 2, 4], { where: { code: 'ACM' }, language: 'fr' }],
		['manufacturers', ManufacturerResolver, [{ countryCode: 'DE' }, 2, 4], { where: { countryCode: 'DE' } }],
		['itemAttributes', ItemAttributeResolver, [{ code: 'SIZE' }, 'fr', 2, 4], { where: { code: 'SIZE' } }],
		['itemVariantAttributes', ItemVariantAttributeResolver, [{ variantId: ID }, 2, 4], { where: { variantId: ID } }]
	] as Array<[string, Class, unknown[], object]>)(
		'%s asks for the page in a total order, retired rows only on request',
		async (field, resolver, args, asked) => {
			const service = { findAll: jest.fn().mockResolvedValue(PAGE) };

			const connection = await new resolver(service)[field](...args);
			await new resolver(service)[field](...args, undefined, true);

			const [[query], [withDeleted]] = service.findAll.mock.calls;
			expect(query).toMatchObject({ ...asked, take: 2, skip: 4 });
			expect(Object.keys(query.order).pop()).toBe('id');
			expect(query).not.toHaveProperty('withDeleted');
			expect(withDeleted).toMatchObject({ withDeleted: true });
			expect(connection).toMatchObject({ nodes: [ROW], totalCount: 5 });
		}
	);

	it('reads the values and the option groups of the stated attribute', async () => {
		const values = { findAllOf: jest.fn().mockResolvedValue(PAGE) };
		await new ItemAttributeValueResolver(values as never).itemAttributeValues(ATTRIBUTE, 'fr', 2, 4);
		expect(values.findAllOf).toHaveBeenCalledWith(
			ATTRIBUTE,
			expect.objectContaining({ language: 'fr', take: 2, skip: 4 })
		);

		const attribute = { id: ATTRIBUTE };
		const attributes = { findOneByIdString: jest.fn().mockResolvedValue(attribute) };
		const links = { groupsOf: jest.fn().mockResolvedValue(PAGE) };
		await new ItemAttributeResolver(attributes as never, links as never).itemAttributeOptionGroups(
			ATTRIBUTE,
			2,
			4,
			undefined,
			true
		);
		expect(links.groupsOf).toHaveBeenCalledWith(attribute, { take: 2, skip: 4, withDeleted: true });
	});

	it.each(['Brand', 'Manufacturer', 'ItemAttribute', 'ItemAttributeValue', 'ItemVariantAttribute'])(
		'declares a page of %s',
		(name) => {
			const connection = definitionOf<ObjectTypeDefinitionNode>('ObjectTypeDefinition', `${name}Connection`);

			expect(connection.fields.map((field) => [field.name.value, namedType(field.type)])).toEqual([
				['nodes', name],
				['edges', `${name}Edge`],
				['totalCount', 'Int'],
				['pageInfo', 'PageInfo']
			]);
		}
	);
});
