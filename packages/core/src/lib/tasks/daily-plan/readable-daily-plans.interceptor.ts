import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { mergeMap, Observable } from 'rxjs';
import { requestNamesRelation } from '../../core/util/request-relations.helper';
import { DailyPlanService } from './daily-plan.service';
import { leadsToDailyPlans } from './loaded-daily-plans';

/**
 * Leaves out of any answer the daily plans its caller may not read, where a request loads them beside another record
 * (an employee's, a team's or a task's `dailyPlans`). The record itself is answered as before.
 *
 * Registered once, for the whole application (`APP_INTERCEPTOR` in `DailyPlanModule`): an employee is reached from
 * most records, so the rule belongs to the plans rather than to each route that leads to them.
 */
@Injectable()
export class ReadableDailyPlansInterceptor implements NestInterceptor {
	constructor(private readonly dailyPlanService: DailyPlanService) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		if (!requestNamesRelation(context, leadsToDailyPlans)) {
			return next.handle();
		}
		return next
			.handle()
			.pipe(mergeMap((answer: unknown) => this.dailyPlanService.withReadableLoadedPlans(answer)));
	}
}
