/**
 * What every route planner reads and returns: the stops to visit, the routes that can visit them (one vehicle, or one
 * technician's day) and the plan. Delivery trips and field-service dispatch share these types.
 *
 * Times are whole seconds since 1970-01-01T00:00:00Z, durations are whole seconds and distances are whole meters,
 * so a plan is plain data that can be stored as JSON and compared exactly.
 */

/** Whole seconds since 1970-01-01T00:00:00Z. */
export type EpochSeconds = number;

/** A position in decimal degrees on the WGS 84 datum: latitude from -90 to 90, longitude from -180 to 180. */
export interface GeoPoint {
	latitude: number;
	longitude: number;
}

/** When service at a stop may start, both ends included. */
export interface TimeWindow {
	opensAt: EpochSeconds;
	closesAt: EpochSeconds;
}

/**
 * Amounts per capacity dimension, under names the consumer chooses (for example `weightKg` and `volumeM3` for a van).
 * A dimension that a route's capacity does not list has no limit on that route.
 *
 * Each amount is a finite number from 0 to 1,000,000,000 with at most 6 decimal places; a planner refuses any other.
 * Planners add and compare amounts as whole millionths of a unit, so 0.1 and 0.2 exactly fill a capacity of 0.3.
 */
export type CapacityLoad = Record<string, number>;

/** Holds a stop on one route at one position: no planner moves it. */
export interface StopLock {
	routeId: string;
	/**
	 * Zero-based position among the route's stops. The stop keeps its order among the route's locked stops and moves
	 * up when fewer stops come before it.
	 */
	position: number;
}

/** A place to visit. */
export interface TripStop {
	id: string;
	/** Absent when the address has no coordinates: the stop is then reported unplaced, never guessed. */
	location?: GeoPoint | null;
	/** Time spent at the stop; none is 0. */
	serviceSeconds?: number;
	/** Service starts inside one of these windows; none means at any time. */
	timeWindows?: TimeWindow[];
	/** What the stop takes from its route's capacity. */
	load?: CapacityLoad;
	lock?: StopLock | null;
}

/** One vehicle, or one technician's day. */
export interface TripRoute {
	id: string;
	start: GeoPoint;
	/** Where the route ends; its start when absent (a round trip). */
	end?: GeoPoint | null;
	departsAt: EpochSeconds;
	/** The latest arrival at the end; none means no limit. */
	returnBy?: EpochSeconds | null;
	/** The limit per capacity dimension; none means no limit at all. */
	capacity?: CapacityLoad;
}

export interface TripPlanRequest {
	routes: TripRoute[];
	stops: TripStop[];
	/** The speed of the travel-time providers that estimate from distance, such as the straight-line one. */
	averageSpeedKmh?: number;
	/** For a planner that draws random choices: the same request and seed give the same plan. */
	seed?: number;
	/** The longest a planner may search before it returns its best plan, in milliseconds. */
	timeBudgetMs?: number;
}

/** Why a stop is on no route, or which constraint a placed stop or a route breaks. */
export enum TripPlanReason {
	/** The stop has no coordinates. */
	NO_LOCATION = 'NO_LOCATION',
	/** No route can take the stop: the request has none, or the stop's lock names a route the request does not have. */
	NO_ROUTE = 'NO_ROUTE',
	/** The stop's windows close before a route can reach it. */
	TIME_WINDOW = 'TIME_WINDOW',
	/** The stop's load does not fit in what is left of a route's capacity. */
	CAPACITY = 'CAPACITY',
	/** A route cannot serve the stop and still reach its end by `returnBy`. */
	ROUTE_HOURS = 'ROUTE_HOURS'
}

/** The travel between two consecutive points of a route. */
export interface TripLeg {
	/** `null`: from the route's start. */
	fromStopId: string | null;
	/** `null`: to the route's end. */
	toStopId: string | null;
	departsAt: EpochSeconds;
	arrivesAt: EpochSeconds;
	distanceMeters: number;
	travelSeconds: number;
}

/** A stop on a route, with its times. */
export interface PlannedStop {
	stopId: string;
	arrivesAt: EpochSeconds;
	/** Waiting at the stop for its window to open. */
	waitSeconds: number;
	startsAt: EpochSeconds;
	departsAt: EpochSeconds;
	/** Placed where its lock holds it. */
	locked: boolean;
}

/** One route of the plan. */
export interface PlannedRoute {
	routeId: string;
	/** In visiting order. */
	stops: PlannedStop[];
	/** From the start to the first stop, between the stops, and from the last stop to the end; none without stops. */
	legs: TripLeg[];
	departsAt: EpochSeconds;
	/** The arrival at the end; the departure for a route without stops, which does not drive. */
	returnsAt: EpochSeconds;
	distanceMeters: number;
	travelSeconds: number;
	waitSeconds: number;
	serviceSeconds: number;
	/** The load of all its stops per dimension. */
	load: CapacityLoad;
}

export interface UnplacedStop {
	stopId: string;
	/**
	 * One reason, even when several routes left the stop out: the built-in planner gives the one the last route of the
	 * request found once it could take no more stops.
	 */
	reason: TripPlanReason;
}

/**
 * A constraint the plan breaks, reported rather than hidden. Only a locked stop is ever placed against a constraint:
 * a planner leaves a free stop unplaced instead.
 */
export interface TripViolation {
	reason: TripPlanReason;
	routeId: string;
	/** `null` when the route as a whole breaks it (a late return). */
	stopId: string | null;
	/** By how much: the seconds late, or the amount over capacity once the stop is on the route. */
	excess: number;
	/** The capacity dimension over its limit; `null` for the other reasons. */
	dimension: string | null;
}

/** What a route planner returns. */
export interface TripPlan {
	/** One per route of the request, in the request's order. */
	routes: PlannedRoute[];
	unplaced: UnplacedStop[];
	violations: TripViolation[];
	distanceMeters: number;
	travelSeconds: number;
	waitSeconds: number;
}

/** A plan with the planner and the travel-time provider that made it. */
export interface TripPlanResult extends TripPlan {
	plannerKey: string;
	travelTimeProviderKey: string;
}
