/**
 * This import must stay FIRST, before any import that pulls a core service or controller: see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../../core/entities/internal';

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CommandBus } from '@nestjs/cqrs';
import { GraphQLModule, GraphQLTypesLoader } from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { GraphQLApiConfigurationOptions } from '@gauzy/common';
import { ConfigService } from '@gauzy/config';
import { ID } from '@gauzy/contracts';
import { BulkExecutor } from '../../api/bulk-executor.service';
import { TransformInterceptor } from '../../core/interceptors/transform.interceptor';
import { createGraphqlModuleOptions } from '../../graphql/graphql-helper';
import { CORE_SCALARS } from '../../graphql/scalars';
import { OrganizationProjectService } from '../../organization-project/organization-project.service';
import {
	EmployeeTrackedDataGuard,
	FeatureFlagGuard,
	OrganizationPermissionGuard,
	PermissionGuard,
	TenantBaseGuard
} from '../../shared/guards';
import { TimeLogConflictAccessGuard } from './guards/time-log-conflict-access.guard';
import { ProjectBudgetLimitFieldResolver, TimeLogResolver } from './time-log.resolver';
import { TimeLogService } from './time-log.service';

/**
 * The project budget report over GraphQL answers a project the caller may not see as the REST route does
 * (ever-co/ever-gauzy#12031): what was spent on it, and nothing of its budget.
 *
 * The app below is the platform's own GraphQL wiring over the committed schema, with the real resolver, the real
 * interceptor and the real scalars, so what is asserted is what a client reads. The guards are let through, and the
 * two services are doubles: the figures and the hidden projects are each decided, and tested, where they are read.
 */

const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const CONFIDENTIAL = '00000000-0000-4000-8000-000000000005';
const WEBSITE = '00000000-0000-4000-8000-000000000006';
const CLIENT = '00000000-0000-4000-8000-000000000007';
const CONFIDENTIAL_NAME = 'Client X redesign';

/** The report as the service answers it: each line with its project object, and no `projectId`. */
const projectBudgets = () => [
	{
		project: { id: CONFIDENTIAL, name: CONFIDENTIAL_NAME, budget: 100, budgetType: 'hours' },
		budgetType: 'hours',
		budget: 100,
		spent: 42.5,
		remainingBudget: 57.5,
		spentPercentage: 42.5
	},
	{
		project: { id: WEBSITE, name: 'Website', budget: 5000, budgetType: 'cost' },
		budgetType: 'cost',
		budget: 5000,
		spent: 1200.5,
		remainingBudget: 3799.5,
		spentPercentage: 24.01
	}
];

/** The line of each project as a caller who may see it reads it, amounts being decimal text on the wire. */
const CONFIDENTIAL_LINE = {
	projectId: CONFIDENTIAL,
	projectHidden: null,
	budgetType: 'hours',
	budget: '100.000000',
	spent: '42.500000',
	remainingBudget: '57.500000',
	spentPercentage: 42.5
};
const WEBSITE_LINE = {
	projectId: WEBSITE,
	projectHidden: null,
	budgetType: 'cost',
	budget: '5000.000000',
	spent: '1200.500000',
	remainingBudget: '3799.500000',
	spentPercentage: 24.01
};

const PROJECT_BUDGETS = `query ($organizationId: ID!) {
	projectBudgetLimit(organizationId: $organizationId) {
		projectId projectHidden budgetType budget spent remainingBudget spentPercentage
	}
}`;

describe('the project budget report over GraphQL and hidden projects', () => {
	const hiddenProjects = jest.fn<Promise<Map<ID, string>>, []>();
	const getProjectBudgetLimit = jest.fn();
	const getClientBudgetLimit = jest.fn();
	let app: INestApplication;

	beforeAll(async () => {
		const snapshot = readFileSync(join(__dirname, '../../graphql/schema/schema.graphql'), 'utf8');
		const configService = { plugins: [], graphqlConfigOptions: {} } as unknown as ConfigService;
		const typesLoader = { mergeTypesByPaths: async () => snapshot } as unknown as GraphQLTypesLoader;

		class ResolverModule {}

		const builder = Test.createTestingModule({
			imports: [
				{
					module: ResolverModule,
					providers: [
						TimeLogResolver,
						ProjectBudgetLimitFieldResolver,
						...CORE_SCALARS,
						{ provide: TimeLogService, useValue: { getProjectBudgetLimit, getClientBudgetLimit } },
						{ provide: OrganizationProjectService, useValue: { hiddenProjects } },
						{ provide: CommandBus, useValue: {} },
						{ provide: BulkExecutor, useValue: {} },
						{ provide: OrganizationPermissionGuard, useValue: { canActivate: () => true } },
						// As in the application: it serializes the answer after the hidden projects were withheld from it
						{ provide: APP_INTERCEPTOR, useClass: TransformInterceptor }
					]
				},
				GraphQLModule.forRootAsync<ApolloDriverConfig>({
					driver: ApolloDriver,
					useFactory: () =>
						createGraphqlModuleOptions(configService, typesLoader, {
							path: 'graphql',
							typePaths: [],
							playground: false,
							debug: false,
							resolverModule: ResolverModule
						} as GraphQLApiConfigurationOptions) as Promise<ApolloDriverConfig>
				})
			]
		});
		const guards = [
			TenantBaseGuard,
			PermissionGuard,
			FeatureFlagGuard,
			EmployeeTrackedDataGuard,
			OrganizationPermissionGuard,
			TimeLogConflictAccessGuard
		];
		for (const guard of guards) {
			builder.overrideGuard(guard).useValue({ canActivate: () => true });
		}

		app = (await builder.compile()).createNestApplication({ logger: false });
		await app.init();
	}, 120_000);

	afterAll(async () => {
		await app?.close();
	});

	beforeEach(() => {
		hiddenProjects.mockReset().mockResolvedValue(new Map([[CONFIDENTIAL, CONFIDENTIAL_NAME]]));
		getProjectBudgetLimit.mockReset().mockImplementation(async () => projectBudgets());
		getClientBudgetLimit.mockReset();
	});

	/** One GraphQL request, answered with the body a client reads. */
	const ask = async (query: string) => {
		const response = await request(app.getHttpServer())
			.post('/graphql')
			.send({ query, variables: { organizationId: ORGANIZATION } });
		return response.body;
	};

	it('answers a hidden project as its id, the marker and the time spent, and every other line as it is', async () => {
		const { data, errors } = await ask(PROJECT_BUDGETS);

		expect(errors).toBeUndefined();
		expect(data).toEqual({
			projectBudgetLimit: [
				{
					projectId: CONFIDENTIAL,
					projectHidden: true,
					budgetType: null,
					budget: null,
					spent: '42.500000',
					remainingBudget: null,
					spentPercentage: null
				},
				WEBSITE_LINE
			]
		});
		expect(hiddenProjects).toHaveBeenCalledTimes(1);
	});

	it('answers every line whole where nothing is hidden from the caller', async () => {
		hiddenProjects.mockResolvedValue(new Map());

		const { data, errors } = await ask(PROJECT_BUDGETS);

		expect(errors).toBeUndefined();
		expect(data).toEqual({ projectBudgetLimit: [CONFIDENTIAL_LINE, WEBSITE_LINE] });
	});

	it('withholds the budget from a client that does not ask for the marker', async () => {
		const { data, errors } = await ask(
			`query ($organizationId: ID!) { projectBudgetLimit(organizationId: $organizationId) { projectId budget } }`
		);

		expect(errors).toBeUndefined();
		expect(data).toEqual({
			projectBudgetLimit: [
				{ projectId: CONFIDENTIAL, budget: null },
				{ projectId: WEBSITE, budget: '5000.000000' }
			]
		});
	});

	it('answers no figure where the hidden projects cannot be read', async () => {
		hiddenProjects.mockRejectedValue(new Error('database unavailable'));

		const { data, errors } = await ask(PROJECT_BUDGETS);

		expect(data ?? null).toBeNull();
		expect(errors).toHaveLength(1);
		expect(getProjectBudgetLimit).not.toHaveBeenCalled();
	});

	it('leaves the budget of a client whole, whatever projects are hidden', async () => {
		getClientBudgetLimit.mockResolvedValue([
			{
				organizationContact: { id: CLIENT, name: 'Acme' },
				budgetType: 'cost',
				budget: 5000,
				spent: 1200.5,
				remainingBudget: 3799.5,
				spentPercentage: 24.01
			}
		]);

		const { data, errors } = await ask(`query ($organizationId: ID!) {
			clientBudgetLimit(organizationId: $organizationId) {
				organizationContactId budgetType budget spent remainingBudget spentPercentage
			}
		}`);

		expect(errors).toBeUndefined();
		expect(data).toEqual({
			clientBudgetLimit: [
				{
					organizationContactId: CLIENT,
					budgetType: 'cost',
					budget: '5000.000000',
					spent: '1200.500000',
					remainingBudget: '3799.500000',
					spentPercentage: 24.01
				}
			]
		});
	});
});
