import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { ID, IProposalNeighboursFindInput } from '@gauzy/contracts';

/**
 * The query of `GET /proposal/:id/neighbours`.
 */
export class ProposalNeighboursQueryDTO implements IProposalNeighboursFindInput {
	/**
	 * The employee selected in the header. When set, the list shows only that employee's
	 * proposals, so the neighbours are looked up among those.
	 */
	@ApiPropertyOptional({ type: () => String })
	@IsOptional()
	@IsUUID()
	readonly employeeId?: ID;
}
