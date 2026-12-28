import { Injectable } from '@nestjs/common';
import { ID, IPerformanceScope } from '@gauzy/contracts';
import { PerformanceCrudService } from '../performance-crud.service';
import { GoalPerformance } from './goal-performance.entity';
import { MikroOrmGoalPerformanceRepository } from './repository/mikro-orm-goal-performance.repository';
import { TypeOrmGoalPerformanceRepository } from './repository/type-orm-goal-performance.repository';

/** Tells which goals of an organization use a record of the setup. */
@Injectable()
export class GoalPerformanceService extends PerformanceCrudService<GoalPerformance> {
	constructor(
		readonly typeOrmGoalPerformanceRepository: TypeOrmGoalPerformanceRepository,
		readonly mikroOrmGoalPerformanceRepository: MikroOrmGoalPerformanceRepository
	) {
		super(typeOrmGoalPerformanceRepository, mikroOrmGoalPerformanceRepository);
	}

	/** Counts the goals in a focus area, those included that were deleted and can still be recovered. */
	countInFocusArea(focusAreaId: ID, { organizationId }: IPerformanceScope): Promise<number> {
		return this.count({ where: { focusAreaId, organizationId } });
	}
}
