import { Injectable, NotFoundException } from '@nestjs/common';
import { FindOptionsWhere, IsNull, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID, OfflineExceptionStatus } from '@gauzy/contracts';
import { TenantAwareCrudService } from '../core/crud';
import { OfflineException } from './offline-exception.entity';
import { MikroOrmOfflineExceptionRepository } from './repository/mikro-orm-offline-exception.repository';
import { TypeOrmOfflineExceptionRepository } from './repository/type-orm-offline-exception.repository';

/** The offline exceptions waiting for a choice, scoped to the caller's tenant. */
@Injectable()
export class OfflineExceptionService extends TenantAwareCrudService<OfflineException> {
	constructor(
		readonly typeOrmOfflineExceptionRepository: TypeOrmOfflineExceptionRepository,
		readonly mikroOrmOfflineExceptionRepository: MikroOrmOfflineExceptionRepository
	) {
		super(typeOrmOfflineExceptionRepository, mikroOrmOfflineExceptionRepository);
	}

	/**
	 * @param operationId The operation the exception was raised for.
	 * @returns The exception, or null when the operation raised none.
	 */
	async findByOperationId(operationId: ID): Promise<OfflineException | null> {
		const [exception] = await this.find({ where: { operationId }, take: 1 });
		return exception ?? null;
	}

	/**
	 * Records the choice picked for an exception, unless a choice is recorded already: an attempt taken over once its
	 * lease went stale can still be running, and the first choice recorded stays the exception's choice.
	 *
	 * @param id The exception.
	 * @param choice The choice and who picked it.
	 * @returns False when a choice was recorded already, and nothing was written.
	 */
	async chooseIfUnchosen(
		id: ID,
		choice: Pick<OfflineException, 'resolution' | 'resolvedByUserId'>
	): Promise<boolean> {
		return this.updateIfMatched({ id, resolution: IsNull() }, choice);
	}

	/**
	 * Forgets a choice its kind refused, while the exception is open and still holds that choice.
	 *
	 * @param id The exception.
	 * @param resolution The choice refused.
	 * @returns False when the exception was resolved meanwhile or holds another choice, and nothing was written.
	 */
	async forgetChoiceIfOpen(id: ID, resolution: string): Promise<boolean> {
		return this.updateIfMatched(
			{ id, status: OfflineExceptionStatus.OPEN, resolution },
			{ resolution: null, resolvedByUserId: null }
		);
	}

	/**
	 * Marks the exception resolved while it is open and still holds the choice that was carried out, so an attempt that
	 * ends after another one resolved it keeps the time it was resolved at.
	 *
	 * @param id The exception.
	 * @param resolution The choice carried out.
	 * @returns False when the exception is resolved already or holds another choice or none, and nothing was written.
	 */
	async resolveIfChosen(id: ID, resolution: string): Promise<boolean> {
		return this.updateIfMatched(
			{ id, status: OfflineExceptionStatus.OPEN, resolution },
			{ status: OfflineExceptionStatus.RESOLVED, resolvedAt: new Date() }
		);
	}

	/** The tenant-aware update reads the row first and answers a row the criteria no longer match as not found. */
	private async updateIfMatched(
		criteria: FindOptionsWhere<OfflineException>,
		patch: QueryDeepPartialEntity<OfflineException>
	): Promise<boolean> {
		try {
			const written = await this.update(criteria, patch);
			return (written as UpdateResult).affected !== 0;
		} catch (error) {
			if (error instanceof NotFoundException) {
				return false;
			}
			throw error;
		}
	}
}
