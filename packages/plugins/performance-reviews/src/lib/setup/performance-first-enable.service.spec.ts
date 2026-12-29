/**
 * What an organization starts with when it first uses the feature, on both ORMs over a real SQLite file.
 */
import '../testing/both-orms';

// The core barrel boots the whole application graph; the services get the parts of it they use.
jest.mock('@gauzy/core', () => jest.requireActual('../testing/performance-core-stand-in').serviceCore());

import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import {
	ID,
	IPerformanceScope,
	IReviewTemplate,
	IWeightedCriterion,
	IWeightedFocusArea,
	RolesEnum
} from '@gauzy/contracts';
import { checkQuestionSetDefinition } from '@gauzy/utils';
import { ACME, countRows, insertRow } from '../testing/performance-database';
import { ACME_SCOPE, asCaller, BOTH_ORMS, PerformanceServices } from '../testing/performance-services';
import { STARTER_QUESTIONS } from './performance-starter-setup';

const SETUP_TABLES = ['focus_area', 'rating_criterion', 'rating_scale', 'review_template'];
const NOTHING = { focus_area: 0, rating_criterion: 0, rating_scale: 0, review_template: 0 };
const STARTER_SETUP = { focus_area: 3, rating_criterion: 6, rating_scale: 1, review_template: 1 };
const SISTER_SCOPE: IPerformanceScope = { tenantId: ACME.tenantId, organizationId: ACME.sisterOrganizationId };

const sum = (entries: Array<{ weight: number }>) => entries.reduce((total, { weight }) => total + weight, 0);

describe.each(BOTH_ORMS)('the first use of the feature on %s', (_name, orm) => {
	let services: PerformanceServices;

	beforeAll(async () => {
		services = await PerformanceServices.open();
	}, 120_000);

	beforeEach(async () => {
		await services.startOn(orm);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		await services?.close();
	});

	const rowCounts = async () => {
		const counts: Record<string, number> = {};
		for (const table of SETUP_TABLES) {
			counts[table] = await countRows(services.dataSource, table);
		}
		return counts;
	};
	/** Any member may send the first request; it is not an administrator's. */
	const asMember = <R>(work: () => Promise<R>, organizationId: ID = ACME.organizationId) =>
		asCaller({ role: RolesEnum.EMPLOYEE, organizationId }, work);

	it('gives the organization a scale with bands, three focus areas, six criteria and one template', async () => {
		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));

		expect(await rowCounts()).toEqual(STARTER_SETUP);
		await asMember(async () => {
			const scale = await services.scales.findDefault(ACME_SCOPE);
			expect(scale?.points.map((point) => point.value)).toEqual([1, 2, 3, 4, 5]);
			expect(scale?.bands).toEqual([
				{ min: 1, max: 1.5, point: 1 },
				{ min: 1.5, max: 2.5, point: 2 },
				{ min: 2.5, max: 3.5, point: 3 },
				{ min: 3.5, max: 4.5, point: 4 },
				{ min: 4.5, max: 5, point: 5 }
			]);

			const [template]: IReviewTemplate[] = await services.templates.find({ where: ACME_SCOPE });
			const focusAreaIds = (await services.focusAreas.list(ACME_SCOPE, true)).items.map((area) => area.id);
			const criterionIds = (await services.criteria.list(ACME_SCOPE, true)).items.map(
				(criterion) => criterion.id
			);
			const areasOf = (entries: IWeightedFocusArea[]) => entries.map((entry) => entry.focusAreaId).sort();
			const criteriaOf = (entries: IWeightedCriterion[]) => entries.map((entry) => entry.criterionId).sort();
			expect(template).toMatchObject({ scaleId: scale?.id, isActive: true, version: 1, ...ACME_SCOPE });
			expect(areasOf(template.focusAreas)).toEqual([...focusAreaIds].sort());
			expect(criteriaOf(template.selfCriteria)).toEqual([...criterionIds].sort());
			expect(criteriaOf(template.reviewerCriteria)).toEqual([...criterionIds].sort());
			for (const weighted of [template.focusAreas, template.selfCriteria, template.reviewerCriteria]) {
				expect(sum(weighted)).toBe(100);
			}
		});
	});

	it('adds nothing on a second use, in the same API process or in another one', async () => {
		const firstEnable = services.firstEnable();
		await asMember(() => firstEnable.ensureStarted(ACME_SCOPE));
		await asMember(() => firstEnable.ensureStarted(ACME_SCOPE));
		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));

		expect(await rowCounts()).toEqual(STARTER_SETUP);
	});

	it('adds nothing for an organization that deleted what it started with', async () => {
		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));
		for (const table of SETUP_TABLES) {
			await services.dataSource.query(`UPDATE "${table}" SET "deletedAt" = datetime('now')`);
		}

		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));

		expect(await rowCounts()).toEqual(STARTER_SETUP);
	});

	it('adds nothing for an organization that has a record of its own', async () => {
		await insertRow(services.dataSource, 'focus_area', { name: 'Delivery' });

		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));

		expect(await rowCounts()).toEqual({ ...NOTHING, focus_area: 1 });
	});

	it('starts each organization on its own', async () => {
		const firstEnable = services.firstEnable();
		await asMember(() => firstEnable.ensureStarted(ACME_SCOPE));
		await asMember(() => firstEnable.ensureStarted(SISTER_SCOPE), ACME.sisterOrganizationId);

		expect(await rowCounts()).toEqual({ focus_area: 6, rating_criterion: 12, rating_scale: 2, review_template: 2 });
		const defaults = await services.dataSource.query(
			`SELECT "organizationId" FROM "rating_scale" WHERE "isDefault" = 1 ORDER BY "organizationId"`
		);
		expect(defaults).toEqual([
			{ organizationId: ACME.organizationId },
			{ organizationId: ACME.sisterOrganizationId }
		]);
	});

	it('starts an organization once when a page sends its requests at the same time', async () => {
		const firstEnable = services.firstEnable();

		await Promise.all([1, 2, 3, 4].map(() => asMember(() => firstEnable.ensureStarted(ACME_SCOPE))));

		expect(await rowCounts()).toEqual(STARTER_SETUP);
	});

	it('leaves nothing behind when it fails, lets the request go on, and tries again with the next one', async () => {
		const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const firstEnable = services.firstEnable();
		// The template comes last: everything before it is written, and has to go again.
		const { templates } = services;
		const failing = jest.spyOn(templates, 'create').mockRejectedValueOnce(new Error('disk full'));

		await asMember(() => firstEnable.ensureStarted(ACME_SCOPE));

		expect(failing).toHaveBeenCalledTimes(1);
		expect(logged).toHaveBeenCalledWith(expect.stringContaining('disk full'));
		expect(await rowCounts()).toEqual(NOTHING);

		await asMember(() => firstEnable.ensureStarted(ACME_SCOPE));
		expect(await rowCounts()).toEqual(STARTER_SETUP);
	});

	it('takes the setup of another process that started the organization first', async () => {
		const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		const { focusAreas } = services;
		jest.spyOn(focusAreas, 'inTransaction').mockImplementationOnce(async () => {
			await insertRow(services.dataSource, 'focus_area', { name: 'Delivery' });
			throw new Error('UNIQUE constraint failed');
		});

		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));

		expect(logged).not.toHaveBeenCalled();
		expect(await rowCounts()).toEqual({ ...NOTHING, focus_area: 1 });
	});

	it('leaves the goals and key results of the organization as they are', async () => {
		const goalsBefore = await services.dataSource.query(`SELECT * FROM "goal"`);
		const keyResultsBefore = await services.dataSource.query(`SELECT * FROM "key_result"`);

		await asMember(() => services.firstEnable().ensureStarted(ACME_SCOPE));

		expect(await services.dataSource.query(`SELECT * FROM "goal"`)).toEqual(goalsBefore);
		expect(await services.dataSource.query(`SELECT * FROM "key_result"`)).toEqual(keyResultsBefore);
		expect(goalsBefore).toEqual([{ id: ACME.goalId, name: 'Grow the business', progress: 40 }]);
		for (const table of ['goal_performance', 'key_result_rollup', 'key_result_metric']) {
			expect(await countRows(services.dataSource, table)).toBe(0);
		}
	});
});

describe('the questions of the starter template', () => {
	it.each(Object.entries(STARTER_QUESTIONS))('of %s are a question set the platform takes', (_kind, questions) => {
		expect(checkQuestionSetDefinition(questions)).toEqual({ valid: true, faults: [] });
	});
});
