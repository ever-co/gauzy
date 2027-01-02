/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { Logger } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { TenantAwareCrudService } from '../core/crud';
import { GoalService } from '../goal/goal.service';
import { KeyResultService } from './keyresult.service';

type Row = Record<string, any>;

/**
 * A goal's progress is a stored number: the weighted average of its key results. Only a progress report moved it, so
 * after a key result was added, deleted or given another weight the goals page showed the old percentage.
 *
 * Both services run for real; the base service they extend is replaced by a store in memory.
 */
describe('KeyResultService — a goal follows its key results', () => {
	let goals: Row[];
	let keyResults: Row[];
	let goalWrites: Row[];
	let goalService: GoalService;
	let service: KeyResultService;

	const progressOf = (goalId: string) => goals.find(({ id }) => id === goalId)?.progress;

	beforeEach(() => {
		// One key result done, one not, both of weight 1
		goals = [
			{ id: 'goal', progress: 50 },
			{ id: 'other', progress: 0 }
		];
		keyResults = [
			{ id: 'done', goalId: 'goal', progress: 100, weight: '1' },
			{ id: 'open', goalId: 'goal', progress: 0, weight: '1' }
		];
		goalWrites = [];
		goalService = new GoalService({} as any, {} as any);
		service = new KeyResultService({} as any, {} as any, goalService);

		const base = TenantAwareCrudService.prototype;
		const rowsOf = (self: unknown) => (self === goalService ? goals : keyResults);
		const save = (self: unknown, entity: Row) => {
			const rows = rowsOf(self);
			if (self === goalService) goalWrites.push(entity);
			let row = rows.find(({ id }) => id === entity.id);
			if (!row) rows.push((row = { id: `new-${rows.length}` }));
			return { ...Object.assign(row, entity) };
		};
		jest.spyOn(base, 'find').mockImplementation(async function (this: unknown, { where, withDeleted }: any) {
			return rowsOf(this)
				.filter((row) => withDeleted || !row.deletedAt)
				.filter((row) =>
					Object.entries(where).every(([key, value]) =>
						value instanceof FindOperator ? value.value.includes(row[key]) : row[key] === value
					)
				)
				.map((row) => ({ ...row })) as any;
		});
		jest.spyOn(base, 'create').mockImplementation(async function (this: unknown, entity: any) {
			return save(this, entity) as any;
		});
		jest.spyOn(base, 'saveMany').mockImplementation(async function (this: unknown, entities: any) {
			return entities.map((entity: Row) => save(this, entity));
		});
		jest.spyOn(base, 'delete').mockImplementation(async (id: any) => {
			keyResults = keyResults.filter((row) => row.id !== id);
			return { affected: 1 } as any;
		});
		const setDeleted = (deletedAt: Date | null) => async (id: any) =>
			Object.assign(keyResults.find((row) => row.id === id) as Row, { deletedAt }) as any;
		jest.spyOn(base, 'softRemove').mockImplementation(setDeleted(new Date()));
		jest.spyOn(base, 'softRecover').mockImplementation(setDeleted(null));
	});

	afterEach(() => jest.restoreAllMocks());

	it('counts a new key result', async () => {
		await service.create({ goalId: 'goal', progress: 0, weight: '2' });
		expect(progressOf('goal')).toBe(25);
	});

	it('counts key results added in bulk', async () => {
		await service.createBulk([
			{ goalId: 'goal', progress: 0, weight: '1' },
			{ goalId: 'goal', progress: 0, weight: '1' }
		] as any);
		expect(progressOf('goal')).toBe(25);
	});

	it('takes a new weight into account, for an edit that does not name the goal', async () => {
		await service.create({ id: 'done', weight: '4' });
		expect(progressOf('goal')).toBe(80);
	});

	it('stops counting a deleted key result, and stands at 0 without any', async () => {
		await service.delete('open');
		expect(progressOf('goal')).toBe(100);
		await service.delete('done');
		expect(progressOf('goal')).toBe(0);
	});

	it('stops counting a soft-deleted key result until it is restored', async () => {
		await service.softRemove('done');
		expect(progressOf('goal')).toBe(0);
		await service.softRecover('done');
		expect(progressOf('goal')).toBe(50);
	});

	it('moves both goals when a key result changes goal', async () => {
		await service.create({ id: 'done', goalId: 'other' });
		expect([progressOf('goal'), progressOf('other')]).toEqual([0, 100]);
	});

	it('writes the goal only when its progress is not what its key results come to', async () => {
		await service.create({ id: 'done', name: 'A new name' });
		expect(goalWrites).toEqual([]);

		goals[0].progress = 100; // left wrong by an earlier change
		await service.create({ id: 'done', name: 'Another name' });
		expect(progressOf('goal')).toBe(50);
	});

	it('answers the saved key result when the goal cannot be written', async () => {
		const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation();
		goalService.create = jest.fn().mockRejectedValue(new Error('no'));
		await expect(service.create({ goalId: 'goal', progress: 0, weight: '1' })).resolves.toMatchObject({
			goalId: 'goal'
		});
		expect(logged).toHaveBeenCalled();
	});
});
