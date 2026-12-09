import { TravelTimeProvider } from './travel-time/travel-time.provider';
import { TripPlan, TripPlanRequest } from './trip.types';

/** What a planner is handed with the request. */
export interface RoutePlannerContext {
	/** The travel-time provider chosen for this run; a planner never picks its own. */
	travelTimes: TravelTimeProvider;
}

/**
 * Orders stops into routes. The built-in planner of this package needs no outside service, and a provider plugin may
 * register another one. A planner is deterministic: the same request, seed and travel times give the same plan.
 */
export interface RoutePlanner {
	/** Unique among the registered planners, and stored with each plan it made. */
	readonly key: string;
	plan(request: TripPlanRequest, context: RoutePlannerContext): Promise<TripPlan>;
}
