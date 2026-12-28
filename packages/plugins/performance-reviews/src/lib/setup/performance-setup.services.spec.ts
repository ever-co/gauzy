/**
 * What focus areas, criteria and scales do with the records of an organization, on both ORMs over a real SQLite file.
 */
import '../testing/both-orms';

// The core barrel boots the whole application graph; the services get the parts of it they use.
jest.mock('@gauzy/core', () => jest.requireActual('../testing/performance-core-stand-in').serviceCore());

import 'reflect-metadata';
import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import {
	ID,
	IPerformanceScope,
	IRatingScaleCreateInput,
	PerformanceErrorCode,
	PerformanceSetupRemovalEnum,
	PerformanceSetupUseEnum,
	RatingCriterionKindEnum,
	RolesEnum
} from '@gauzy/contracts';
import { ACME, insertRow } from '../testing/performance-database';
import { ACME_SCOPE, asCaller, BOTH_ORMS, ICaller, PerformanceServices } from '../testing/performance-services';

/** An administrator reaches every organization of the tenant, so what a test shows about scope is the service's own. */
const ADMIN: ICaller = { role: RolesEnum.ADMIN };
const SISTER_SCOPE: IPerformanceScope = { tenantId: ACME.tenantId, organizationId: ACME.sisterOrganizationId };
const { DELETED, DEACTIVATED } = PerformanceSetupRemovalEnum;

/** What a test holds up between the read and the write of a service. */
interface IReadsRecords {
	get(id: ID, scope: IPerformanceScope): Promise<unknown>;
}

function scaleOf(name: string, more: Partial<IRatingScaleCreateInput> = {}): IRatingScaleCreateInput {
	return {
		name,
		points: [
			{ value: 1, label: 'Low' },
			{ value: 2, label: 'Mid' },
			{ value: 3, label: 'High' }
		],
		...more
	};
}

/** The status and the code a request is refused with. */
async function refusalOf(work: Promise<unknown>): Promise<{ status: number; code: string }> {
	const error = await work.then(
		() => undefined,
		(reason) => reason
	);
	expect(error).toBeInstanceOf(HttpException);
	return { status: error.getStatus(), code: error.getResponse()['code'] };
}

describe.each(BOTH_ORMS)('the performance setup on %s', (_name, orm) => {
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

	const asAdmin = <R>(work: () => Promise<R>) => asCaller(ADMIN, work);
	/** Lets another request commit a change right after the next request read its record. */
	const changeAfterRead = (records: IReadsRecords, ...statements: Array<[string, unknown[]]>) => {
		const get = records.get.bind(records);
		jest.spyOn(records, 'get').mockImplementationOnce(async (id, scope) => {
			const read = await get(id, scope);
			for (const [sql, parameters] of statements) {
				await services.dataSource.query(sql, parameters);
			}
			return read;
		});
	};
	const namesOf = async (records: Promise<{ items: Array<{ name: string }> }>) =>
		(await records).items.map((record) => record.name);

	describe('focus areas', () => {
		it('are created for the tenant and the organization, listed by name and changed member by member', async () => {
			await asAdmin(async () => {
				const quality = await services.focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE);
				await services.focusAreas.createFocusArea(
					{ name: 'Delivery', description: 'On time.', isActive: false },
					ACME_SCOPE
				);

				expect(await namesOf(services.focusAreas.list(ACME_SCOPE))).toEqual(['Delivery', 'Quality']);
				expect(await namesOf(services.focusAreas.list(ACME_SCOPE, true))).toEqual(['Quality']);
				expect(await namesOf(services.focusAreas.list(ACME_SCOPE, false))).toEqual(['Delivery']);

				await services.focusAreas.updateFocusArea(quality.id, { description: 'It lasts.' }, ACME_SCOPE);
				await services.focusAreas.updateFocusArea(
					quality.id,
					{ name: 'Craft', isActive: undefined },
					ACME_SCOPE
				);
				const changed = await services.focusAreas.get(quality.id, ACME_SCOPE);
				expect(changed).toMatchObject({
					name: 'Craft',
					description: 'It lasts.',
					isActive: true,
					...ACME_SCOPE
				});
			});
		});

		it('take a name once in an organization, in whatever case, and again when the first is deleted', async () => {
			await asAdmin(async () => {
				const first = await services.focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE);
				const other = await services.focusAreas.createFocusArea({ name: 'Delivery' }, ACME_SCOPE);
				const taken = { status: 409, code: PerformanceErrorCode.NAME_TAKEN };

				expect(await refusalOf(services.focusAreas.createFocusArea({ name: 'QUALITY' }, ACME_SCOPE))).toEqual(
					taken
				);
				expect(
					await refusalOf(services.focusAreas.updateFocusArea(other.id, { name: 'quality' }, ACME_SCOPE))
				).toEqual(taken);
				// Its own name in another case is no conflict, and neither is the name in another organization.
				await services.focusAreas.updateFocusArea(first.id, { name: 'quality' }, ACME_SCOPE);
				await services.focusAreas.createFocusArea({ name: 'Quality' }, SISTER_SCOPE);

				await services.focusAreas.remove(first.id, ACME_SCOPE);
				await services.focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE);
				expect(await namesOf(services.focusAreas.list(ACME_SCOPE))).toEqual(['Delivery', 'Quality']);
			});
		});

		it('say that a name is taken when another request took it after the check', async () => {
			await asAdmin(async () => {
				const { focusAreas } = services;
				// The other request commits between this one's check and its write: the unique index refuses the write.
				jest.spyOn(focusAreas, 'create').mockImplementationOnce(async () => {
					await insertRow(services.dataSource, 'focus_area', { name: 'Quality' });
					throw new Error('UNIQUE constraint failed');
				});

				expect(await refusalOf(focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE))).toEqual({
					status: 409,
					code: PerformanceErrorCode.NAME_TAKEN
				});
			});
		});

		it('keep what another request changed after they were read', async () => {
			await asAdmin(async () => {
				const { id } = await services.focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE);
				changeAfterRead(services.focusAreas, [
					`UPDATE "focus_area" SET "description" = 'Theirs', "isActive" = 0 WHERE "id" = ?`,
					[id]
				]);

				const changed = await services.focusAreas.updateFocusArea(id, { name: 'Craft' }, ACME_SCOPE);

				expect(changed).toMatchObject({ name: 'Craft', description: 'Theirs', isActive: false });
			});
		});

		it('are deleted when nothing uses them', async () => {
			await asAdmin(async () => {
				const { id } = await services.focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE);

				expect(await services.focusAreas.remove(id, ACME_SCOPE)).toEqual({ id, outcome: DELETED, usedBy: [] });
				await expect(services.focusAreas.get(id, ACME_SCOPE)).rejects.toThrow(NotFoundException);
				expect((await services.stored('focus_area', id))?.['deletedAt']).not.toBeNull();
			});
		});

		it('are deactivated instead when a template or a goal uses them, and stay where they are used', async () => {
			await asAdmin(async () => {
				const { id } = await services.focusAreas.createFocusArea({ name: 'Quality' }, ACME_SCOPE);
				const scaleId = (await services.scales.createScale(scaleOf('Three'), ACME_SCOPE)).id;
				const focusAreas = JSON.stringify([{ focusAreaId: id, weight: 100 }]);
				await services.addTemplate({ scaleId, focusAreas });
				await insertRow(services.dataSource, 'goal_performance', { goalId: ACME.goalId, focusAreaId: id });

				expect(await services.focusAreas.remove(id, ACME_SCOPE)).toEqual({
					id,
					outcome: DEACTIVATED,
					usedBy: [
						{ kind: PerformanceSetupUseEnum.REVIEW_TEMPLATE, count: 1 },
						{ kind: PerformanceSetupUseEnum.GOAL, count: 1 }
					]
				});
				expect(await services.focusAreas.get(id, ACME_SCOPE)).toMatchObject({ isActive: false });
				expect(await services.stored('focus_area', id)).toMatchObject({ deletedAt: null, isActive: 0 });
			});
		});

		it('of another organization or another tenant are not found, and stay as they are', async () => {
			const { id } = await asAdmin(() => services.focusAreas.createFocusArea({ name: 'Quality' }, SISTER_SCOPE));
			const foreignId = await insertRow(services.dataSource, 'focus_area', {
				name: 'Quality',
				tenantId: ACME.otherTenantId,
				organizationId: ACME.otherOrganizationId
			});

			await asAdmin(async () => {
				for (const wanted of [id, foreignId]) {
					await expect(services.focusAreas.get(wanted, ACME_SCOPE)).rejects.toThrow(NotFoundException);
					await expect(
						services.focusAreas.updateFocusArea(wanted, { name: 'Mine' }, ACME_SCOPE)
					).rejects.toThrow(NotFoundException);
					await expect(services.focusAreas.remove(wanted, ACME_SCOPE)).rejects.toThrow(NotFoundException);
				}
				expect(await namesOf(services.focusAreas.list(ACME_SCOPE))).toEqual([]);
				// Naming the other tenant's organization does not reach its rows either: the tenant is the caller's.
				const foreignScope = { tenantId: ACME.otherTenantId, organizationId: ACME.otherOrganizationId };
				expect(await namesOf(services.focusAreas.list(foreignScope))).toEqual([]);
			});
			for (const stored of [id, foreignId]) {
				expect(await services.stored('focus_area', stored)).toMatchObject({ name: 'Quality', deletedAt: null });
			}
		});
	});

	describe('rating criteria', () => {
		it('are general and active unless stated, with their examples by point', async () => {
			await asAdmin(async () => {
				const examples = [
					{ point: 5, text: 'Sets the example.' },
					{ point: 1, text: 'Misses most dates.' }
				];
				const { id } = await services.criteria.createCriterion({ name: 'Results', examples }, ACME_SCOPE);

				expect(await services.criteria.get(id, ACME_SCOPE)).toMatchObject({
					name: 'Results',
					kind: RatingCriterionKindEnum.GENERAL,
					skillId: null,
					isActive: true,
					examples: [examples[1], examples[0]]
				});
				await services.criteria.updateCriterion(id, { examples: [] }, ACME_SCOPE);
				expect((await services.criteria.get(id, ACME_SCOPE)).examples).toBeNull();
			});
		});

		it('have one example for a point', async () => {
			const examples = [
				{ point: 5, text: 'One' },
				{ point: 5, text: 'Another' }
			];

			const refused = asAdmin(() => services.criteria.createCriterion({ name: 'Results', examples }, ACME_SCOPE));

			expect(await refusalOf(refused)).toEqual({
				status: 400,
				code: PerformanceErrorCode.CRITERION_EXAMPLES_INVALID
			});
		});

		it.each([
			['none', undefined],
			['one of another organization', ACME.sisterSkillId],
			['one of another tenant', ACME.otherSkillId]
		])('as a competency are refused with %s as their skill', async (_case, skillId) => {
			const input = { name: 'SQL', kind: RatingCriterionKindEnum.COMPETENCY, skillId };

			expect(await refusalOf(asAdmin(() => services.criteria.createCriterion(input, ACME_SCOPE)))).toEqual({
				status: 400,
				code: PerformanceErrorCode.CRITERION_SKILL_REQUIRED
			});
		});

		it('rate a skill as a competency only', async () => {
			await asAdmin(async () => {
				const { id } = await services.criteria.createCriterion(
					{ name: 'SQL', kind: RatingCriterionKindEnum.COMPETENCY, skillId: ACME.skillId },
					ACME_SCOPE
				);
				const unexpected = { status: 400, code: PerformanceErrorCode.CRITERION_SKILL_UNEXPECTED };
				const general = { name: 'Results', skillId: ACME.skillId };
				expect(await refusalOf(services.criteria.createCriterion(general, ACME_SCOPE))).toEqual(unexpected);
				expect(
					await refusalOf(
						services.criteria.updateCriterion(
							id,
							{ kind: RatingCriterionKindEnum.VALUE, skillId: ACME.skillId },
							ACME_SCOPE
						)
					)
				).toEqual(unexpected);

				await services.criteria.updateCriterion(id, { name: 'Queries' }, ACME_SCOPE);
				expect(await services.criteria.get(id, ACME_SCOPE)).toMatchObject({
					name: 'Queries',
					skillId: ACME.skillId
				});

				await services.criteria.updateCriterion(id, { kind: RatingCriterionKindEnum.VALUE }, ACME_SCOPE);
				expect(await services.criteria.get(id, ACME_SCOPE)).toMatchObject({
					kind: RatingCriterionKindEnum.VALUE,
					skillId: null
				});
			});
		});

		it('keep what another request changed after they were read', async () => {
			await asAdmin(async () => {
				const { id } = await services.criteria.createCriterion({ name: 'Results' }, ACME_SCOPE);
				const examples = [{ point: 5, text: 'Sets the example.' }];
				changeAfterRead(services.criteria, [
					`UPDATE "rating_criterion"
						SET "kind" = 'COMPETENCY', "skillId" = ?, "examples" = ?, "description" = 'Theirs', "isActive" = 0
						WHERE "id" = ?`,
					[ACME.skillId, JSON.stringify(examples), id]
				]);

				const changed = await services.criteria.updateCriterion(id, { name: 'Outcomes' }, ACME_SCOPE);

				expect(changed).toMatchObject({
					name: 'Outcomes',
					description: 'Theirs',
					kind: RatingCriterionKindEnum.COMPETENCY,
					skillId: ACME.skillId,
					examples,
					isActive: false
				});
			});
		});

		it('can still be renamed as a competency whose skill was deleted', async () => {
			const id = await insertRow(services.dataSource, 'rating_criterion', {
				name: 'SQL',
				kind: RatingCriterionKindEnum.COMPETENCY,
				skillId: null
			});

			const renamed = await asAdmin(() => services.criteria.updateCriterion(id, { name: 'Queries' }, ACME_SCOPE));

			expect(renamed).toMatchObject({ name: 'Queries', kind: RatingCriterionKindEnum.COMPETENCY, skillId: null });
		});

		it.each(['selfCriteria', 'reviewerCriteria'])(
			'are deactivated when a template has them in %s',
			async (list) => {
				await asAdmin(async () => {
					const { id } = await services.criteria.createCriterion({ name: 'Results' }, ACME_SCOPE);
					const spare = await services.criteria.createCriterion({ name: 'Teamwork' }, ACME_SCOPE);
					const scaleId = (await services.scales.createScale(scaleOf('Three'), ACME_SCOPE)).id;
					await services.addTemplate({ scaleId, [list]: JSON.stringify([{ criterionId: id, weight: 100 }]) });

					expect(await services.criteria.remove(id, ACME_SCOPE)).toEqual({
						id,
						outcome: DEACTIVATED,
						usedBy: [{ kind: PerformanceSetupUseEnum.REVIEW_TEMPLATE, count: 1 }]
					});
					expect((await services.criteria.remove(spare.id, ACME_SCOPE)).outcome).toBe(DELETED);
					expect(await namesOf(services.criteria.list(ACME_SCOPE))).toEqual(['Results']);
				});
			}
		);
	});

	describe('rating scales', () => {
		/** The names of the default scales of an organization: one, always. */
		const defaultsOf = async (scope: IPerformanceScope = ACME_SCOPE) => {
			const { items } = await services.scales.list(scope);
			return items.filter((scale) => scale.isDefault).map((scale) => scale.name);
		};

		it('get the scores nearest to each point without bands, and the first of an organization is its default', async () => {
			await asAdmin(async () => {
				const { id } = await services.scales.createScale(scaleOf('Three', { isDefault: false }), ACME_SCOPE);
				await services.scales.createScale(scaleOf('Other'), ACME_SCOPE);

				expect(await services.scales.get(id, ACME_SCOPE)).toMatchObject({
					isDefault: true,
					bands: [
						{ min: 1, max: 1.5, point: 1 },
						{ min: 1.5, max: 2.5, point: 2 },
						{ min: 2.5, max: 3, point: 3 }
					]
				});
				expect(await defaultsOf()).toEqual(['Three']);
				await services.scales.createScale(scaleOf('Sister'), SISTER_SCOPE);
				expect(await defaultsOf(SISTER_SCOPE)).toEqual(['Sister']);
			});
		});

		it('have one default: a new one, created or changed, takes the place of the current one', async () => {
			await asAdmin(async () => {
				const first = await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				await services.scales.createScale(scaleOf('Second', { isDefault: true }), ACME_SCOPE);
				expect(await defaultsOf()).toEqual(['Second']);

				const changed = await services.scales.updateScale(first.id, { isDefault: true }, ACME_SCOPE);
				expect(changed.isDefault).toBe(true);
				expect(await defaultsOf()).toEqual(['First']);
			});
		});

		it('keep the current default when the new one cannot be written', async () => {
			await asAdmin(async () => {
				await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const { id } = await services.scales.createScale(scaleOf('Second'), ACME_SCOPE);
				const update = services.scales.update.bind(services.scales);
				jest.spyOn(services.scales, 'update').mockImplementation(async function (this: unknown, ...args) {
					if ((args[0] as { id?: string }).id === id) {
						throw new Error('disk full');
					}
					return update.apply(this, args);
				});

				await expect(services.scales.updateScale(id, { isDefault: true }, ACME_SCOPE)).rejects.toThrow(
					'disk full'
				);
				expect(await defaultsOf()).toEqual(['First']);
			});
		});

		it('are never left without an active default', async () => {
			await asAdmin(async () => {
				const { id } = await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const spare = await services.scales.createScale(scaleOf('Second', { isActive: false }), ACME_SCOPE);
				const required = { status: 409, code: PerformanceErrorCode.DEFAULT_SCALE_REQUIRED };
				const inactive = { status: 409, code: PerformanceErrorCode.DEFAULT_SCALE_INACTIVE };
				const { scales } = services;

				expect(await refusalOf(scales.updateScale(id, { isDefault: false }, ACME_SCOPE))).toEqual(required);
				expect(await refusalOf(scales.updateScale(id, { isActive: false }, ACME_SCOPE))).toEqual(required);
				expect(await refusalOf(scales.remove(id, ACME_SCOPE))).toEqual(required);
				expect(await refusalOf(scales.updateScale(spare.id, { isDefault: true }, ACME_SCOPE))).toEqual(
					inactive
				);
				expect(
					await refusalOf(
						scales.createScale(scaleOf('Third', { isDefault: true, isActive: false }), ACME_SCOPE)
					)
				).toEqual(inactive);

				await scales.updateScale(spare.id, { isDefault: true, isActive: true }, ACME_SCOPE);
				expect(await defaultsOf()).toEqual(['Second']);
			});
		});

		describe('that another request makes the default after they were read', () => {
			/** A default scale, and a second one that becomes the default once the next request has read it. */
			const becomingDefault = async () => {
				await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const { id } = await services.scales.createScale(scaleOf('Second'), ACME_SCOPE);
				changeAfterRead(
					services.scales,
					[`UPDATE "rating_scale" SET "isDefault" = 0`, []],
					[`UPDATE "rating_scale" SET "isDefault" = 1 WHERE "id" = ?`, [id]]
				);
				return id;
			};

			it('stay the default when they are renamed', async () => {
				await asAdmin(async () => {
					const id = await becomingDefault();

					await services.scales.updateScale(id, { name: 'Renamed' }, ACME_SCOPE);

					expect(await defaultsOf()).toEqual(['Renamed']);
				});
			});

			it.each([{ isActive: false }, { isDefault: false }])('are not changed to %p', async (input) => {
				await asAdmin(async () => {
					const id = await becomingDefault();

					expect(await refusalOf(services.scales.updateScale(id, input, ACME_SCOPE))).toEqual({
						status: 409,
						code: PerformanceErrorCode.DEFAULT_SCALE_REQUIRED
					});
					expect(await services.stored('rating_scale', id)).toMatchObject({ isDefault: 1, isActive: 1 });
				});
			});

			it.each([
				['deactivated while a template uses them', true],
				['deleted while nothing does', false]
			])('are not %s', async (_case, isUsed) => {
				await asAdmin(async () => {
					const id = await becomingDefault();
					if (isUsed) {
						await services.addTemplate({ scaleId: id });
					}

					expect(await refusalOf(services.scales.remove(id, ACME_SCOPE))).toEqual({
						status: 409,
						code: PerformanceErrorCode.DEFAULT_SCALE_REQUIRED
					});
					expect(await services.stored('rating_scale', id)).toMatchObject({
						isDefault: 1,
						isActive: 1,
						deletedAt: null
					});
				});
			});
		});

		it('become an active default when another request deactivates them after they were read', async () => {
			await asAdmin(async () => {
				await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const { id } = await services.scales.createScale(scaleOf('Second'), ACME_SCOPE);
				changeAfterRead(services.scales, [`UPDATE "rating_scale" SET "isActive" = 0 WHERE "id" = ?`, [id]]);

				const changed = await services.scales.updateScale(id, { isDefault: true }, ACME_SCOPE);

				expect(changed).toMatchObject({ isDefault: true, isActive: true });
			});
		});

		it('leave the default as it is when another request deletes them after they were read', async () => {
			await asAdmin(async () => {
				await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const { id } = await services.scales.createScale(scaleOf('Second'), ACME_SCOPE);
				changeAfterRead(services.scales, [
					`UPDATE "rating_scale" SET "deletedAt" = '2026-01-01 00:00:00' WHERE "id" = ?`,
					[id]
				]);

				await expect(services.scales.updateScale(id, { isDefault: true }, ACME_SCOPE)).rejects.toThrow(
					NotFoundException
				);
				expect(await defaultsOf()).toEqual(['First']);
			});
		});

		it('are deactivated when a template uses them, and deleted otherwise', async () => {
			await asAdmin(async () => {
				await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const used = await services.scales.createScale(scaleOf('Used'), ACME_SCOPE);
				const spare = await services.scales.createScale(scaleOf('Spare'), ACME_SCOPE);
				await services.addTemplate({ scaleId: used.id });

				expect(await services.scales.remove(used.id, ACME_SCOPE)).toEqual({
					id: used.id,
					outcome: DEACTIVATED,
					usedBy: [{ kind: PerformanceSetupUseEnum.REVIEW_TEMPLATE, count: 1 }]
				});
				expect((await services.scales.remove(spare.id, ACME_SCOPE)).outcome).toBe(DELETED);
				expect(await namesOf(services.scales.list(ACME_SCOPE))).toEqual(['First', 'Used']);
				expect(await services.stored('rating_scale', used.id)).toMatchObject({ isActive: 0, deletedAt: null });
			});
		});

		it('keep their bands while the values of the points stay, and get new ones with new values', async () => {
			await asAdmin(async () => {
				const bands = [
					{ min: 1, max: 1.2, point: 1 },
					{ min: 1.2, max: 2.8, point: 2 },
					{ min: 2.8, max: 3, point: 3 }
				];
				const { id } = await services.scales.createScale(scaleOf('Three', { bands }), ACME_SCOPE);
				const points = scaleOf('').points.map((point) => ({ ...point, label: `${point.label}!` }));

				await services.scales.updateScale(id, { points }, ACME_SCOPE);
				const relabelled = await services.scales.get(id, ACME_SCOPE);
				expect(relabelled.points.map((point) => point.label)).toEqual(['Low!', 'Mid!', 'High!']);
				expect(relabelled.bands).toEqual(bands);

				const wider = [...points.slice(0, 2), { value: 6, label: 'Top' }];
				await services.scales.updateScale(id, { points: wider }, ACME_SCOPE);
				expect((await services.scales.get(id, ACME_SCOPE)).bands).toEqual([
					{ min: 1, max: 1.5, point: 1 },
					{ min: 1.5, max: 4, point: 2 },
					{ min: 4, max: 6, point: 6 }
				]);
				expect(await refusalOf(services.scales.updateScale(id, { bands }, ACME_SCOPE))).toEqual({
					status: 400,
					code: PerformanceErrorCode.SCALE_BANDS_INVALID
				});
			});
		});

		it('replace the default once more when another request replaced it at the same time', async () => {
			await asAdmin(async () => {
				await services.scales.createScale(scaleOf('First'), ACME_SCOPE);
				const { id } = await services.scales.createScale(scaleOf('Second'), ACME_SCOPE);
				jest.spyOn(services.scales, 'inTransaction').mockImplementationOnce(async () => {
					// The other request goes first, and its default is the one the unique index then holds.
					await services.dataSource.query(`UPDATE "rating_scale" SET "isDefault" = 0`);
					await insertRow(services.dataSource, 'rating_scale', {
						name: 'Third',
						points: '[]',
						bands: '[]',
						isDefault: 1
					});
					throw new ConflictException('UNIQUE constraint failed');
				});

				await services.scales.updateScale(id, { isDefault: true }, ACME_SCOPE);

				expect(await defaultsOf()).toEqual(['Second']);
			});
		});
	});
});
