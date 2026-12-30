import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { PUBLIC_METHOD_METADATA } from '@gauzy/constants';
import { readsEveryEmployeeMoney, withoutMoneyOfOthersAnywhere } from './employee-money';
import { callerEmployeeId } from './pay-rate';

/**
 * Leaves the money fields of every employee but the caller's own (billing rates, and the income, expense and bonus
 * averages) out of any route's answer, for a caller who does not see every employee's money: a time log's employee,
 * a team's members, the employee a report line is about, whatever relations the caller asked for. The employee
 * routes leave them out themselves (`employee-money.ts`); this applies the same rule to every other route. A caller's
 * filter, sort or select on them is refused by the read itself (`caller-restricted-columns.config.ts`).
 *
 * Registered once, for the whole application (`APP_INTERCEPTOR` in `AppModule`), after the serialization
 * interceptor, so it reads the answer as the route built it, while each entity still has its class. A public route
 * (`@Public()`) chooses itself what an employee shows and is answered as it built it.
 */
@Injectable()
export class EmployeeMoneyInterceptor implements NestInterceptor {
	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		if (isPublicRoute(context) || readsEveryEmployeeMoney()) {
			return next.handle();
		}
		const ownEmployeeId = callerEmployeeId();
		return next.handle().pipe(map((response: unknown) => withoutMoneyOfOthersAnywhere(response, ownEmployeeId)));
	}
}

/** Whether the route, or its controller, is marked `@Public()`. */
function isPublicRoute(context: ExecutionContext): boolean {
	const targets = [context.getHandler?.(), context.getClass?.()];
	return targets.some((target) => !!target && Reflect.getMetadata(PUBLIC_METHOD_METADATA, target) === true);
}
