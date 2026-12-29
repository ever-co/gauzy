import { ID, IMatchingCriterions } from '@gauzy/contracts';
import { assertGraphNotForeign } from '@gauzy/core';
import { ObjectLiteral, Repository } from 'typeorm';

/** What a criterion points at besides its preset and its employee, which the handlers look up themselves. */
const referencesOf = ({ category, categoryId, occupation, occupationId }: IMatchingCriterions) => ({
	category,
	categoryId,
	occupation,
	occupationId
});

/**
 * Refuses criteria whose category or occupation is a row of another tenant.
 *
 * The handlers save through raw repositories, which check no id of the request.
 *
 * @param repository The repository the criteria are saved with.
 * @param criteria The criteria as requested.
 * @param tenantId The caller's tenant.
 * @throws ForbiddenException when a criterion names a row of another tenant.
 */
export async function assertCriterionReferences(
	repository: Repository<ObjectLiteral>,
	criteria: IMatchingCriterions[],
	tenantId: ID
): Promise<void> {
	const { manager, metadata } = repository;

	await assertGraphNotForeign(manager, metadata, criteria.map(referencesOf), tenantId);
}
