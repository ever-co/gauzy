// cspell:ignore subscr ptions ubscriptions
import '../entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { RequestContext } from '../context';
import {
	Feature,
	Integration,
	IntegrationTenant,
	Language,
	OrganizationLanguage,
	Report,
	Tag,
	Task,
	Tenant,
	User,
	UserOrganization
} from '../entities/internal';
import { MultiORMEnum } from '../utils';
import { CrudService } from '../crud/crud.service';
import { relationEdges, relationGraphOf } from '../testing/relation-graph';
import { assertSensitiveRelationsAllowed } from './sensitive-relations.helper';
import { SERVER_BUILT_RELATIONS_OF_UNOWNED_ROWS } from './unowned-row-relations.config';
import { assertConditionsStayInTenant, assertRelationsStayInTenant } from './unowned-row-relations.helper';

/**
 * A language, a feature, an integration or a report belongs to no tenant: every tenant shares the row. The rows joined
 * to it are therefore those of every tenant, whatever the caller may do in their own.
 */
describe('relations of a row no tenant owns', () => {
	const inRequest = (request: Record<string, unknown> = {}) => {
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({ _req: request } as never);
		jest.spyOn(RequestContext, 'currentRequest').mockReturnValue(request);
	};

	const load = (root: Function, relations: unknown) => () =>
		assertSensitiveRelationsAllowed(relationGraphOf(root), relations);
	const read = (root: Function, conditions: unknown) => () =>
		assertConditionsStayInTenant(relationGraphOf(root), conditions);

	beforeEach(() => {
		inRequest();
		// The strongest caller there is: the refusal does not depend on what they may do in their own tenant
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
	});

	afterEach(() => jest.restoreAllMocks());

	describe('in the requested relations', () => {
		it.each([
			['the array form', ['organizationLanguages']],
			['the comma-separated form', 'organizationLanguages'],
			['the object form', { organizationLanguages: { organization: true } }],
			['an array of objects', [{ organizationLanguages: { tenant: 'x' } }]]
		])('refuses the organizations that use a language, in %s', (_form: string, relations: unknown) => {
			expect(load(Language, relations)).toThrow(ForbiddenException);
		});

		it.each([
			['the author of a language', Language, 'createdByUser'],
			['the tenants a feature is set for', Feature, 'featureOrganizations.organization'],
			['the tags of an integration', Integration, 'tags'],
			['the tenants a report is set for', Report, 'reportOrganizations.tenant']
		])('refuses %s', (_case: string, root: Function, path: string) => {
			expect(load(root, [path])).toThrow(ForbiddenException);
		});

		it.each([
			['a language of the organization', OrganizationLanguage, 'language.organizationLanguages.organization'],
			['an integration of the tenant', IntegrationTenant, 'integration.tags.organization'],
			['a task', Task, 'tenant.featureOrganizations.feature.featureOrganizations.organization'],
			['the user', User, 'tenant.featureOrganizations.feature.featureOrganizations.tenant']
		])('refuses a path that comes from %s and goes on through a shared row', (_case, root, path) => {
			expect(load(root, [path])).toThrow(ForbiddenException);
		});

		it('refuses the ids of the related rows like the rows', () => {
			const service = new LanguageReads();

			return expect(service.findAll({ loadRelationIds: true } as never)).rejects.toThrow(ForbiddenException);
		});
	});

	describe('in the conditions of a read', () => {
		it.each([
			['a filter', { where: { organizationLanguages: { organization: { name: 'A' } } } }],
			['one of several filters', { where: [{ name: 'A' }, { organizationLanguages: { tenantId: 'x' } }] }],
			['a filter under an operator', { where: { $or: [{ organizationLanguages: { level: 'A' } }] } }],
			['a filter on a dotted path', { where: { 'organizationLanguages.organization.name': 'A' } }],
			['a sort', { order: { organizationLanguages: { organization: { name: 'ASC' } } } }],
			['a select', { select: { organizationLanguages: { organization: { name: true } } } }],
			['a select in the array form', { select: ['organizationLanguages.organization.name'] }]
		])('refuses %s', (_case: string, conditions: unknown) => {
			expect(read(Language, conditions)).toThrow(ForbiddenException);
		});

		it('refuses a filter that goes on through a shared row', () => {
			const where = { tenant: { featureOrganizations: { feature: { featureOrganizations: { tenantId: 'x' } } } } };

			expect(read(Task, { where })).toThrow(ForbiddenException);
		});

		it('answers a filter, a sort and a select on the shared row itself', () => {
			const conditions = { where: { code: 'en' }, order: { name: 'ASC' }, select: { name: true } };

			expect(read(Language, conditions)).not.toThrow();
			expect(read(OrganizationLanguage, { where: { language: { code: 'en' } } })).not.toThrow();
		});

		it('reads a filter whose entities refer to each other', () => {
			const language: Record<string, unknown> = { code: 'en' };
			language['self'] = language;

			expect(read(OrganizationLanguage, { where: { language } })).not.toThrow();
		});
	});

	describe('through the reads every service inherits', () => {
		const filter = { organizationLanguages: { organization: { name: 'A' } } } as never;
		const reads: Array<[string, (service: LanguageReads) => Promise<unknown>]> = [
			['findAll, by relation', (service) => service.findAll({ relations: ['organizationLanguages'] } as never)],
			['findAll, by filter', (service) => service.findAll({ where: filter })],
			['find', (service) => service.find({ order: filter })],
			['count', (service) => service.count({ where: filter })],
			['countBy', (service) => service.countBy(filter)],
			['findOneByOptions', (service) => service.findOneByOptions({ where: filter })],
			['findOneByWhereOptions', (service) => service.findOneByWhereOptions(filter)]
		];

		it.each(reads)('refuses it in %s, before the store is asked', async (_name, run) => {
			const service = new LanguageReads();

			await expect(run(service)).rejects.toThrow(ForbiddenException);
			expect(service.asked).not.toHaveBeenCalled();
		});
	});

	describe('what stays open', () => {
		it.each([
			[
				'the web app, which reads the signed-in user',
				User,
				['role', 'tenant', 'tenant.featureOrganizations', 'tenant.featureOrganizations.feature']
			],
			[
				'the team app, which reads the organizations of the signed-in user',
				UserOrganization,
				[
					'organization',
					'organization.contact',
					'organization.featureOrganizations',
					'organization.featureOrganizations.feature'
				]
			]
		])('answers the feature settings %s with at sign-in', (_case: string, root: Function, relations: string[]) => {
			expect(load(root, relations)).not.toThrow();
			expect(load(root, relations.join(','))).not.toThrow();
		});

		it('answers the organizations and the features of a tenant', () => {
			expect(load(Tenant, ['organizations', 'featureOrganizations.feature'])).not.toThrow();
		});

		it('answers the shared row of a tenant row, and the author of a tenant row', () => {
			expect(load(OrganizationLanguage, ['language', 'organization'])).not.toThrow();
			expect(load(IntegrationTenant, ['integration', 'integration.integrationTypes'])).not.toThrow();
			expect(load(Task, ['createdByUser'])).not.toThrow();
		});

		it('leaves a seed, a migration or a job alone: no request is in progress', () => {
			jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue(undefined as never);

			expect(load(Language, ['organizationLanguages.organization'])).not.toThrow();
			expect(read(Language, { where: { organizationLanguages: { level: 'A' } } })).not.toThrow();
		});
	});

	describe('a tag, which may belong to no tenant and be used by all of them', () => {
		it.each([
			['the organizations that use it', ['tags.organizations']],
			['the tasks that carry it', { tags: { tasks: true } }],
			['what lies behind them', 'tags.employees.user']
		])('refuses %s once another row led to it', (_case: string, relations: unknown) => {
			expect(load(Task, relations)).toThrow(ForbiddenException);
		});

		it('refuses a filter and a sort on them', () => {
			expect(read(Task, { where: { tags: { organizations: { name: 'A' } } } })).toThrow(ForbiddenException);
			expect(read(Task, { order: { tags: { users: { email: 'ASC' } } } })).toThrow(ForbiddenException);
		});

		it('answers the tags of a row, their type and their team', () => {
			expect(load(Task, ['tags', 'tags.tagType', 'tags.organizationTeam'])).not.toThrow();
			expect(read(Task, { where: { tags: { name: 'A' } } })).not.toThrow();
		});

		it("answers what carries the caller's own tags, read from the tags", () => {
			expect(load(Tag, ['employees', 'tasks', 'organizations'])).not.toThrow();
		});
	});

	describe('the relations of a plugin', () => {
		const column = (propertyName: string) => ({ propertyName });
		const owned = (name: string, relations: Record<string, () => unknown> = {}) =>
			entity(name, [column('id'), column('tenantId')], relations);
		const entity = (name: string, columns: unknown[], relations: Record<string, () => unknown>): any => ({
			name,
			columns,
			findRelationWithPropertyPath: (path: string) =>
				relations[path] ? { inverseEntityMetadata: relations[path]() } : undefined
		});
		// The registry is a plugin of its own, so its entities are drawn here by name
		const PLUGIN = (): any =>
			entity('Plugin', [column('id')], {
				versions: () => owned('PluginVersion', { sources: () => owned('PluginSource'), plugin: PLUGIN }),
				settings: () => owned('PluginSetting'),
				uploadedBy: () => owned('User'),
				subscriptions: () => owned('PluginSubscription', { pluginTenant: () => owned('PluginTenant') })
			});
		const INSTALLATION = () => owned('PluginInstallation', { plugin: PLUGIN });
		const ownSubscriptions = { subscriptions: { pluginTenant: { enabled: true } } };

		it('answers what the marketplace shows, from the plugin itself only', () => {
			const relations = ['versions', 'versions.sources', 'uploadedBy'];

			expect(() => assertRelationsStayInTenant(PLUGIN(), relations)).not.toThrow();
			expect(() => assertRelationsStayInTenant(INSTALLATION(), ['plugin.uploadedBy'])).toThrow(
				ForbiddenException
			);
		});

		it('answers the plugin page of the desktop app, which sorts on the versions', () => {
			const order = { versions: { releaseDate: 'DESC' } };
			inRequest({ query: { relations: ['versions', 'versions.sources', 'category', 'uploadedBy'], order } });

			expect(() => assertConditionsStayInTenant(PLUGIN(), { order })).not.toThrow();
			expect(() => assertConditionsStayInTenant(INSTALLATION(), { order: { plugin: order } })).toThrow(
				ForbiddenException
			);
			expect(() => assertConditionsStayInTenant(PLUGIN(), { order: { settings: { key: 'ASC' } } })).toThrow(
				ForbiddenException
			);
		});

		it('refuses the settings of the tenants, and a filter on the publisher', () => {
			expect(() => assertRelationsStayInTenant(PLUGIN(), ['settings'])).toThrow(ForbiddenException);
			expect(() => assertConditionsStayInTenant(PLUGIN(), { where: { uploadedBy: { email: 'a' } } })).toThrow(
				ForbiddenException
			);
		});

		it('answers the subscriptions the server asks for', () => {
			inRequest({ query: { relations: 'version,version.sources,pluginTenant' }, params: {}, body: {} });

			const relations = SERVER_BUILT_RELATIONS_OF_UNOWNED_ROWS['Plugin'];
			expect(() => assertRelationsStayInTenant(PLUGIN(), relations)).not.toThrow();
			expect(() => assertConditionsStayInTenant(PLUGIN(), { where: ownSubscriptions })).not.toThrow();
		});

		it.each([
			['the query string', { query: { relations: ['subscriptions'] } }],
			['a filter', { query: { where: { subscriptions: { status: 'active' } } } }],
			['a JSON parameter', { query: { data: '{"relations":["subscr\\u0069ptions"]}' } }],
			['a GraphQL document', { body: { query: '{ plugins(relations: ["\\u{73}ubscriptions"]) { id } }' } }]
		])('refuses them when the request names them in %s', (_place: string, request: Record<string, unknown>) => {
			inRequest(request);

			expect(() => assertRelationsStayInTenant(PLUGIN(), ['subscriptions'])).toThrow(ForbiddenException);
			expect(() => assertConditionsStayInTenant(PLUGIN(), { where: ownSubscriptions })).toThrow(
				ForbiddenException
			);
		});
	});

	it('knows every relation of the core entities that leaves a shared row', () => {
		const authors = ['createdByUser', 'updatedByUser', 'deletedByUser'];
		const roots = [Feature, Integration, Language, Report];
		const names = roots.map((root) => root.name);

		const crossings = relationEdges()
			.filter(({ from, property }) => names.includes(from) && !authors.includes(property))
			.filter(({ from, property }) => {
				const root = roots.find(({ name }) => name === from) as Function;
				const target = relationGraphOf(root).findRelationWithPropertyPath(property)?.inverseEntityMetadata;
				return target?.columns.some(({ propertyName }) => propertyName === 'tenantId');
			})
			.map(({ from, property }) => `${from}.${property}`);

		expect(crossings.sort()).toEqual([
			'Feature.featureOrganizations',
			'Integration.tags',
			'Language.organizationLanguages',
			'Report.reportOrganizations'
		]);
	});
});

/** The reads of `CrudService` over the languages, with a store that only records that it was asked. */
class LanguageReads extends CrudService<Language> {
	readonly asked: jest.Mock;

	constructor() {
		const asked = jest.fn().mockResolvedValue([[], 0]);
		const graph = relationGraphOf(Language);
		const organizationLanguages = { propertyPath: 'organizationLanguages' };
		const repository = {
			metadata: { ...graph, relations: [organizationLanguages] },
			findAndCount: asked,
			find: asked,
			findOne: asked,
			findOneBy: asked,
			count: asked
		};
		super(repository as never, {} as never);
		this.asked = asked;
	}

	override get ormType(): MultiORMEnum {
		return MultiORMEnum.TypeORM;
	}
}
