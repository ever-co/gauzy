import { Injectable, Logger } from '@nestjs/common';
import { DeleteResult, FindOptionsWhere, In, SaveOptions } from 'typeorm';
import { ID, IGoal } from '@gauzy/contracts';
import { TenantAwareCrudService } from './../core/crud';
import { IFindOneOptions, IPartialEntity } from '../core/crud/icrud.service';
import { LegacyFindOneOptions } from '../core/utils';
import { GoalService } from '../goal/goal.service';
import { goalProgress } from '../keyresult-update/keyresult-progress';
import { KeyResult } from './keyresult.entity';
import { TypeOrmKeyResultRepository } from './repository/type-orm-keyresult.repository';
import { MikroOrmKeyResultRepository } from './repository/mikro-orm-keyresult.repository';

@Injectable()
export class KeyResultService extends TenantAwareCrudService<KeyResult> {
	private readonly logger = new Logger(KeyResultService.name);

	constructor(
		typeOrmKeyResultRepository: TypeOrmKeyResultRepository,
		mikroOrmKeyResultRepository: MikroOrmKeyResultRepository,
		private readonly goalService: GoalService
	) {
		super(typeOrmKeyResultRepository, mikroOrmKeyResultRepository);
	}

	/**
	 * Adds a key result, or changes one when the payload names it, and brings its goal's progress up to date.
	 *
	 * @param entity - The key result to add, or the id and the columns to change.
	 * @returns The saved key result.
	 */
	public async create(entity: IPartialEntity<KeyResult>): Promise<KeyResult> {
		return this.withGoalProgress([entity], () => super.create(entity));
	}

	/**
	 * Creates or updates multiple key results in bulk (Upsert).
	 *
	 * @param {KeyResult[]} input - An array of `KeyResult` objects to be saved into the database.
	 * @returns {Promise<KeyResult[]>} - A promise resolving to the saved key results.
	 *
	 * @description
	 * This method performs a bulk save operation, which creates new entries or updates existing ones
	 * based on the primary key (upsert semantics). It delegates to the `saveMany()` helper which
	 * utilizes TypeORM's `save()` method for efficient persistence.
	 */
	async createBulk(input: KeyResult[]): Promise<KeyResult[]> {
		return this.withGoalProgress(input, () => this.saveMany(input));
	}

	/**
	 * Deletes a key result and brings its goal's progress up to date. A call with object criteria is a service-level
	 * call and keeps the base behaviour.
	 *
	 * @param criteria - The key result's id, or criteria.
	 * @param options - Additional where conditions, passed to the base method unchanged.
	 * @returns The delete result.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<KeyResult>,
		options?: LegacyFindOneOptions<KeyResult>
	): Promise<DeleteResult> {
		return this.withGoalProgress(typeof criteria === 'string' ? [{ id: criteria }] : [], () =>
			super.delete(criteria, options)
		);
	}

	/**
	 * Soft deletes a key result and brings its goal's progress up to date.
	 */
	public async softRemove(
		id: ID,
		options?: IFindOneOptions<KeyResult>,
		saveOptions?: SaveOptions
	): Promise<KeyResult> {
		return this.withGoalProgress([{ id }], () => super.softRemove(id, options, saveOptions));
	}

	/**
	 * Restores a soft-deleted key result and brings its goal's progress up to date.
	 */
	public async softRecover(
		id: ID,
		options?: IFindOneOptions<KeyResult>,
		saveOptions?: SaveOptions
	): Promise<KeyResult> {
		return this.withGoalProgress([{ id }], () => super.softRecover(id, options, saveOptions));
	}

	/**
	 * Runs a write of key results, then stores the weighted progress of every goal they were under before it or are
	 * under after it. A goal's progress is a stored number, so without this it kept counting a deleted key result, and
	 * left out a new one or a new weight, until the next progress report.
	 *
	 * The key results are saved by then: a goal that cannot be brought up to date is logged rather than answered as a
	 * failed write, which would invite the caller to add the same key result again.
	 *
	 * @param entities - The key results the write names: their ids, and the goal they are put under, where stated.
	 * @param write - The write.
	 * @returns What the write answered.
	 */
	private async withGoalProgress<R>(entities: IPartialEntity<KeyResult>[], write: () => Promise<R>): Promise<R> {
		const goalIds = await this.goalIdsOf(entities);
		const result = await write();
		try {
			for (const goalId of goalIds) {
				// The goal's own read, so one the caller cannot reach is left as it is
				const [goal] = await this.goalService.find({ where: { id: goalId } });
				const progress = goalProgress(await this.find({ where: { goalId } as FindOptionsWhere<KeyResult> }));
				if (goal && goal.progress !== progress) {
					await this.goalService.create({ id: goalId, progress });
				}
			}
		} catch (error) {
			this.logger.error(
				'The progress of a goal could not be brought up to date with its key results',
				error?.stack
			);
		}
		return result;
	}

	/** The goals key results are under now (soft-deleted ones too) and the goals they are put under. */
	private async goalIdsOf(entities: IPartialEntity<KeyResult>[]): Promise<Set<ID>> {
		const ids = entities.map(({ id }) => id as ID).filter(Boolean);
		const stored = ids.length
			? await this.find({ where: { id: In(ids) } as FindOptionsWhere<KeyResult>, withDeleted: true })
			: [];
		const stated = entities.map(({ goalId, goal }) => goalId ?? (goal as IGoal)?.id ?? goal);

		return new Set([...stored.map(({ goalId }) => goalId), ...(stated as ID[])].filter(Boolean));
	}
}
