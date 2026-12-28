/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { PipeTransform, Type } from '@nestjs/common';
import { PIPES_METADATA } from '@nestjs/common/constants';
import { getMetadataArgsStorage } from 'typeorm';
import { Contact, Deal, OrganizationContact, Pipeline, PipelineStage } from '../core/entities/internal';
import { CandidateController } from '../candidate/candidate.controller';
import { ContactController } from '../contact/contact.controller';
import { DealController } from '../deal/deal.controller';
import { EmployeeController } from '../employee/employee.controller';
import { MerchantController } from '../merchant/merchant.controller';
import { OrganizationContactController } from '../organization-contact/organization-contact.controller';
import { PipelineController } from '../pipeline/pipeline.controller';
import { WarehouseController } from '../warehouse/warehouse.controller';
import { OrganizationBelongsToUserConstraint } from './validators/constraints/organization-belongs-to-user.constraint';
import {
	CONTACT_CRM_FIELDS,
	DEAL_CRM_FIELDS,
	ORGANIZATION_CONTACT_CRM_FIELDS,
	PIPELINE_CRM_FIELDS,
	PIPELINE_STAGE_CRM_FIELDS,
	withoutDealCrmFields,
	withoutOrganizationContactCrmFields,
	withoutPipelineCrmFields
} from './crm-fields';

const ID = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const STAGE = '00000000-0000-4000-8000-000000000003';

/** Every one of `fields` with a value: what a page sends back when it returns the record it read. */
const stated = (fields: readonly string[]): Record<string, unknown> =>
	Object.fromEntries(fields.map((field) => [field, `the ${field}`]));

type Body = Record<string, unknown>;

/** Runs the body through the pipe of the route, as the framework does for its `@Body()` argument. */
async function piped(controller: Type, route: string, body: unknown): Promise<unknown> {
	const handler = controller.prototype[route];
	const pipes: PipeTransform[] = Reflect.getMetadata(PIPES_METADATA, handler) ?? [];
	const types: unknown[] = Reflect.getMetadata('design:paramtypes', controller.prototype, route);
	const metatype = types[route === 'update' ? 1 : 0] as Type;

	let value = body;
	for (const pipe of pipes) {
		value = await pipe.transform(value, { type: 'body', metatype });
	}
	return value;
}

const contactDetails = { firstName: 'Luz', city: 'Sofia' };
const CONTACT_WITH_CRM = { ...contactDetails, ...stated(CONTACT_CRM_FIELDS) };

const deal = { title: 'Renewal', probability: 3, stageId: STAGE, organizationId: ORG };
const party = { name: 'The Mill', primaryPhone: '555', organizationId: ORG };
const pipeline = { name: 'Sales', organizationId: ORG };
const stage = { id: STAGE, name: 'New', index: 1 };
const store = { name: 'Main', code: 'M1', email: 'main@acme.example', organizationId: ORG };
const shop = { ...store, currency: 'EUR' };
const profile = { organizationId: ORG, user: { firstName: 'Ada', email: 'ada@acme.example' }, password: 'a password' };

describe('the columns of the CRM', () => {
	it.each([
		['OrganizationContact', OrganizationContact, ORGANIZATION_CONTACT_CRM_FIELDS],
		['Contact', Contact, CONTACT_CRM_FIELDS],
		['Deal', Deal, DEAL_CRM_FIELDS],
		['Pipeline', Pipeline, PIPELINE_CRM_FIELDS],
		['PipelineStage', PipelineStage, PIPELINE_STAGE_CRM_FIELDS]
	])('are columns of %s, each named once', (_name, entity, fields: readonly string[]) => {
		const columns = getMetadataArgsStorage()
			.columns.filter((column) => column.target === entity)
			.map((column) => column.propertyName);

		expect(fields.filter((field) => !columns.includes(field))).toEqual([]);
		expect(new Set(fields).size).toBe(fields.length);
	});
});

describe('the routes that existed before the CRM', () => {
	// Whether the caller may reach the organization is read from the database, and is not in question here.
	beforeAll(() => {
		jest.spyOn(OrganizationBelongsToUserConstraint.prototype, 'validate').mockResolvedValue(true);
	});
	afterAll(() => jest.restoreAllMocks());

	/** `[route, what was sent, what reaches the service]` */
	const forwarded: Array<[string, () => Promise<unknown>, unknown]> = [
		[
			'PUT /deals/:id',
			async () => {
				const update = jest.fn();
				const body = await piped(DealController, 'update', { ...deal, ...stated(DEAL_CRM_FIELDS) });
				await new DealController({ update } as never).update(ID, body as never);
				return update.mock.calls[0][1];
			},
			deal
		],
		[
			'POST /deals',
			async () => {
				const create = jest.fn();
				const body = await piped(DealController, 'create', { ...deal, ...stated(DEAL_CRM_FIELDS) });
				await new DealController({ create } as never).create(body as never);
				return create.mock.calls[0][0];
			},
			deal
		],
		...(['create', 'update'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of a contact with its details`,
			async () => {
				const execute = jest.fn();
				const controller = new OrganizationContactController({} as never, { execute } as never);
				const body = await piped(OrganizationContactController, route, {
					...party,
					...stated(ORGANIZATION_CONTACT_CRM_FIELDS),
					contact: CONTACT_WITH_CRM
				});
				await (route === 'create' ? controller.create(body as never) : controller.update(ID, body as never));
				return execute.mock.calls[0][0].input;
			},
			{ ...party, contact: contactDetails }
		]),
		...(['create', 'update'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of contact details`,
			async () => {
				const service = { create: jest.fn(), update: jest.fn() };
				const controller = new ContactController(service as never);
				const body = await piped(ContactController, route, CONTACT_WITH_CRM);
				if (route === 'create') {
					await controller.create(body as never);
					return service.create.mock.calls[0][0];
				}
				await controller.update(ID, body as never);
				return service.update.mock.calls[0][1];
			},
			contactDetails
		]),
		...(['create', 'update'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of a pipeline with its stages`,
			async () => {
				const service = { create: jest.fn(), update: jest.fn() };
				const controller = new PipelineController(service as never);
				const body = await piped(PipelineController, route, {
					...pipeline,
					...stated(PIPELINE_CRM_FIELDS),
					stages: [{ ...stage, ...stated(PIPELINE_STAGE_CRM_FIELDS) }, stage]
				});
				if (route === 'create') {
					await controller.create(body as never);
					return service.create.mock.calls[0][0];
				}
				await controller.update(ID, body as never);
				return service.update.mock.calls[0][1];
			},
			{ ...pipeline, stages: [stage, stage] }
		]),
		...(['create', 'update'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of a merchant with its address`,
			async () => {
				const service = { create: jest.fn(), update: jest.fn() };
				const controller = new MerchantController(service as never);
				const body = await piped(MerchantController, route, { ...shop, contact: CONTACT_WITH_CRM });
				if (route === 'create') {
					await controller.create(body as never);
					return service.create.mock.calls[0][0];
				}
				await controller.update(ID, body as never);
				return service.update.mock.calls[0][1];
			},
			{ ...shop, contact: contactDetails }
		]),
		...(['create', 'update'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of a warehouse with its address`,
			async () => {
				const service = { create: jest.fn() };
				const controller = new WarehouseController(service as never, {} as never);
				const body = await piped(WarehouseController, route, { ...store, contact: CONTACT_WITH_CRM });
				await (route === 'create' ? controller.create(body as never) : controller.update(ID, body as never));
				return service.create.mock.calls[0][0];
			},
			{ ...store, contact: contactDetails, ...(route === 'update' ? { id: ID } : {}) }
		]),
		...(['create', 'createBulk'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of a candidate with an address`,
			async () => {
				const execute = jest.fn();
				const controller = new CandidateController({} as never, { execute } as never);
				const sent = { ...profile, contact: CONTACT_WITH_CRM };
				if (route === 'create') {
					await controller.create(sent as never, 'en' as never, undefined as never);
					return execute.mock.calls[0][0].input;
				}
				await controller.createBulk(
					{ list: [sent] } as never,
					'en' as never,
					'en' as never,
					undefined as never
				);
				return execute.mock.calls[0][0].input[0];
			},
			{ ...profile, contact: contactDetails }
		]),
		...(['create', 'createBulk'] as const).map((route): [string, () => Promise<unknown>, unknown] => [
			`${route} of an employee with an address`,
			async () => {
				const execute = jest.fn();
				const controller = new EmployeeController({} as never, { execute } as never, {} as never, {} as never);
				const sent = { ...profile, contact: CONTACT_WITH_CRM };
				if (route === 'create') {
					await controller.create(sent as never, undefined as never, 'en' as never);
					return execute.mock.calls[0][0].input;
				}
				await controller.createBulk(
					{ list: [sent] } as never,
					'en' as never,
					'en' as never,
					undefined as never
				);
				return execute.mock.calls[0][0].input[0];
			},
			{ ...profile, contact: contactDetails }
		])
	];

	it.each(forwarded)('%s hands on what it always did, without the columns', async (_route, send, expected) => {
		expect(plain(await send())).toEqual(expected);
	});
});

/** The value as it would be sent: a pipe may answer an instance of its DTO, whose unset members are `undefined`. */
const plain = (value: unknown): Body => JSON.parse(JSON.stringify(value));

describe('leaving out the columns', () => {
	it('returns a body without them as it is', () => {
		const body = { ...party, contact: contactDetails };

		expect(withoutOrganizationContactCrmFields(body)).toBe(body);
		expect(withoutDealCrmFields(deal)).toBe(deal);
	});

	it('never changes the body that was sent', () => {
		const body = { ...pipeline, isDefault: true, stages: [{ ...stage, color: '#ffffff' }] };
		const before = structuredClone(body);

		expect(withoutPipelineCrmFields(body)).toEqual({ ...pipeline, stages: [stage] });
		expect(body).toEqual(before);
	});

	it.each([null, undefined, 'text', 7])('hands on %p, which has no members', (value) => {
		expect(withoutDealCrmFields(value)).toBe(value);
		expect(withoutPipelineCrmFields(value)).toBe(value);
		expect(withoutOrganizationContactCrmFields(value)).toBe(value);
	});

	it('hands on contact details, and stages, of another shape', () => {
		expect(withoutOrganizationContactCrmFields({ name: 'A', contact: null })).toEqual({ name: 'A', contact: null });
		expect(withoutPipelineCrmFields({ name: 'A', stages: 'none' })).toEqual({ name: 'A', stages: 'none' });
	});
});
