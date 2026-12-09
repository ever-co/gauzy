import { RoutePlanner, RoutePlannerContext } from '../route-planner.contract';
import { TravelEstimate, TravelMatrix } from '../travel-time/travel-time.provider';
import {
	EpochSeconds,
	GeoPoint,
	PlannedRoute,
	PlannedStop,
	StopLock,
	TripLeg,
	TripPlan,
	TripPlanReason,
	TripPlanRequest,
	TripRoute,
	TripStop,
	TripViolation,
	UnplacedStop
} from '../trip.types';
import {
	ExactLoad,
	addExactLoads,
	assertLoadAmounts,
	assertRouteTimes,
	assertServiceSeconds,
	assertTimeWindows,
	assertWholeAmount,
	earliestServiceStart,
	exactExcesses,
	exactLoadOf,
	loadAmount,
	loadOfExact,
	secondsLate,
	serviceSecondsOf
} from './stop-constraints';

export const NEAREST_NEIGHBOR_PLANNER_KEY = 'nearest-neighbor';

/** A stop with coordinates, at its row of the travel matrix. */
interface MatrixStop {
	stop: TripStop;
	point: number;
	load: ExactLoad;
}

interface LockedStop extends MatrixStop {
	lock: StopLock;
}

/** A route while it is built. */
interface RouteBuild {
	route: TripRoute;
	/** The matrix row of the route's end. */
	end: number;
	/** The matrix row of the last point reached. */
	at: number;
	/** When the route can leave that point. */
	clock: EpochSeconds;
	capacity: ExactLoad;
	load: ExactLoad;
	stops: PlannedStop[];
	legs: TripLeg[];
	violations: TripViolation[];
}

/** The request laid out on the rows of one travel matrix. */
interface Layout {
	points: GeoPoint[];
	routes: RouteBuild[];
	free: MatrixStop[];
	locked: LockedStop[];
	/** Why each stop not on a route was left out. */
	reasons: Map<string, TripPlanReason>;
}

/** Serving a stop next on a route. */
interface Visit {
	target: MatrixStop;
	travel: TravelEstimate;
	arrivesAt: EpochSeconds;
	startsAt: EpochSeconds;
	departsAt: EpochSeconds;
	/** After the stop's last window closed; only a locked stop is ever late. */
	lateSeconds: number;
}

type Evaluation = { visit: Visit; reason: null } | { visit: null; reason: TripPlanReason };

/**
 * The built-in planner: it needs nothing but a travel-time provider. Each route, in the request's order, takes one
 * free stop after the other: the one whose service can start soonest from where the route is (the nearest one when no
 * window makes the route wait), among those that fit the route's capacity, one of their windows and the route's
 * `returnBy`. A locked stop is placed at its position whatever it breaks, and what it breaks is reported. Ties go to
 * the stop listed first, so the same request and travel times always give the same plan, without `seed` or
 * `timeBudgetMs`.
 *
 * It holds no time back for the locked stops further down a route: a locked stop that the free stops before it make
 * late is reported as a violation. A free stop that no route takes is reported with the reason the last route of the
 * request left it out for, found once that route could take no more stops.
 */
export class NearestNeighborPlanner implements RoutePlanner {
	readonly key = NEAREST_NEIGHBOR_PLANNER_KEY;

	async plan(request: TripPlanRequest, context: RoutePlannerContext): Promise<TripPlan> {
		assertRequest(request);
		const layout = layOut(request);
		const matrix = await travelMatrix(layout, request, context);
		const pool = [...layout.free];
		for (const build of layout.routes) {
			const locked = lockedOn(build.route, layout.locked);
			fillRoute(build, locked, pool, matrix, layout.reasons);
		}
		const routes = layout.routes.map((build) => closeRoute(build, matrix));
		return summarize(request, layout, routes);
	}
}

function assertRequest(request: TripPlanRequest): void {
	const routeIds = request.routes.map((route) => route.id);
	const stopIds = request.stops.map((stop) => stop.id);
	assertUniqueIds(routeIds, 'route');
	assertUniqueIds(stopIds, 'stop');
	for (const route of request.routes) {
		assertRouteTimes(route);
		assertLoadAmounts(route.capacity, `Route ${route.id}: capacity`);
	}
	for (const stop of request.stops) {
		assertServiceSeconds(stop);
		assertTimeWindows(stop);
		assertLoadAmounts(stop.load, `Stop ${stop.id}: load`);
	}
}

function assertUniqueIds(ids: string[], kind: string): void {
	const seen = new Set<string>();
	for (const id of ids) {
		if (seen.has(id)) {
			throw new RangeError(`The request lists the ${kind} ${id} twice.`);
		}
		seen.add(id);
	}
}

function layOut(request: TripPlanRequest): Layout {
	const points: GeoPoint[] = [];
	const routes = request.routes.map((route) => startRoute(route, points));
	const layout: Layout = { points, routes, free: [], locked: [], reasons: new Map() };
	const listedRouteIds = request.routes.map((route) => route.id);
	const routeIds = new Set(listedRouteIds);
	for (const stop of request.stops) {
		addStop(layout, stop, routeIds);
	}
	return layout;
}

function startRoute(route: TripRoute, points: GeoPoint[]): RouteBuild {
	const start = addPoint(points, route.start);
	const end = addPoint(points, route.end ?? route.start);
	const capacity = exactLoadOf(route.capacity);
	return {
		route,
		end,
		at: start,
		clock: route.departsAt,
		capacity,
		load: new Map(),
		stops: [],
		legs: [],
		violations: []
	};
}

function addPoint(points: GeoPoint[], point: GeoPoint): number {
	points.push(point);
	return points.length - 1;
}

function addStop(layout: Layout, stop: TripStop, routeIds: Set<string>): void {
	const location = stop.location;
	if (!location) {
		layout.reasons.set(stop.id, TripPlanReason.NO_LOCATION);
		return;
	}
	const lock = stop.lock;
	if (lock) {
		addLockedStop(layout, stop, lock, location, routeIds);
		return;
	}
	if (layout.routes.length === 0) {
		layout.reasons.set(stop.id, TripPlanReason.NO_ROUTE);
		return;
	}
	const point = addPoint(layout.points, location);
	const load = exactLoadOf(stop.load);
	layout.free.push({ stop, point, load });
}

function addLockedStop(
	layout: Layout,
	stop: TripStop,
	lock: StopLock,
	location: GeoPoint,
	routeIds: Set<string>
): void {
	if (!routeIds.has(lock.routeId)) {
		layout.reasons.set(stop.id, TripPlanReason.NO_ROUTE);
		return;
	}
	const point = addPoint(layout.points, location);
	const load = exactLoadOf(stop.load);
	layout.locked.push({ stop, point, load, lock });
}

/** One call to the provider for the whole request, and none when no stop can go on a route. */
async function travelMatrix(
	layout: Layout,
	request: TripPlanRequest,
	context: RoutePlannerContext
): Promise<TravelMatrix> {
	const placeable = layout.free.length + layout.locked.length;
	if (placeable === 0) {
		return [];
	}
	const matrix = await context.travelTimes.matrix(layout.points, { averageSpeedKmh: request.averageSpeedKmh });
	assertTravelMatrix(matrix, context.travelTimes.key);
	return matrix;
}

/** A provider plugin's answer is held to whole seconds and meters, none negative: a leg never arrives before it leaves. */
function assertTravelMatrix(matrix: TravelMatrix, providerKey: string): void {
	for (const [from, row] of matrix.entries()) {
		for (const [to, estimate] of row.entries()) {
			const label = `Travel-time provider ${providerKey}: matrix[${from}][${to}]`;
			assertWholeAmount(estimate.travelSeconds, `${label}.travelSeconds`);
			assertWholeAmount(estimate.distanceMeters, `${label}.distanceMeters`);
		}
	}
}

function lockedOn(route: TripRoute, locked: LockedStop[]): LockedStop[] {
	const onRoute = locked.filter((stop) => stop.lock.routeId === route.id);
	return onRoute.sort((first, second) => first.lock.position - second.lock.position);
}

function fillRoute(
	build: RouteBuild,
	locked: LockedStop[],
	pool: MatrixStop[],
	matrix: TravelMatrix,
	reasons: Map<string, TripPlanReason>
): void {
	let placed = true;
	while (placed) {
		placed = placeNext(build, locked, pool, matrix, reasons);
	}
}

/** Places the stop that comes next on the route; `false` when none is left that the route can take. */
function placeNext(
	build: RouteBuild,
	locked: LockedStop[],
	pool: MatrixStop[],
	matrix: TravelMatrix,
	reasons: Map<string, TripPlanReason>
): boolean {
	if (isLockedStopDue(build, locked)) {
		return placeFirstLocked(build, locked, matrix);
	}
	const nearest = nearestFreeVisit(build, pool, matrix, reasons);
	if (nearest) {
		takeFree(pool, nearest.target, reasons);
		visit(build, nearest, false);
		return true;
	}
	// No free stop fits before the next locked one, which moves up.
	return placeFirstLocked(build, locked, matrix);
}

function isLockedStopDue(build: RouteBuild, locked: LockedStop[]): boolean {
	if (locked.length === 0) {
		return false;
	}
	return locked[0].lock.position <= build.stops.length;
}

function placeFirstLocked(build: RouteBuild, locked: LockedStop[], matrix: TravelMatrix): boolean {
	const next = locked.shift();
	if (!next) {
		return false;
	}
	const forced = forcedVisit(build, next, matrix);
	visit(build, forced, true);
	recordLockedViolations(build, forced);
	return true;
}

function nearestFreeVisit(
	build: RouteBuild,
	pool: MatrixStop[],
	matrix: TravelMatrix,
	reasons: Map<string, TripPlanReason>
): Visit | null {
	let nearest: Visit | null = null;
	for (const target of pool) {
		const evaluation = evaluateFree(build, target, matrix);
		if (evaluation.visit === null) {
			reasons.set(target.stop.id, evaluation.reason);
		} else if (comesFirst(evaluation.visit, nearest)) {
			nearest = evaluation.visit;
		}
	}
	return nearest;
}

function evaluateFree(build: RouteBuild, target: MatrixStop, matrix: TravelMatrix): Evaluation {
	const load = addExactLoads(build.load, target.load);
	const excesses = exactExcesses(load, build.capacity);
	if (excesses.length > 0) {
		return rejection(TripPlanReason.CAPACITY);
	}
	const { travel, arrivesAt } = arrival(build, target, matrix);
	const startsAt = earliestServiceStart(arrivesAt, target.stop.timeWindows);
	if (startsAt === null) {
		return rejection(TripPlanReason.TIME_WINDOW);
	}
	const departsAt = startsAt + serviceSecondsOf(target.stop);
	if (!returnsInTime(build, target.point, departsAt, matrix)) {
		return rejection(TripPlanReason.ROUTE_HOURS);
	}
	return { visit: { target, travel, arrivesAt, startsAt, departsAt, lateSeconds: 0 }, reason: null };
}

function rejection(reason: TripPlanReason): Evaluation {
	return { visit: null, reason };
}

function forcedVisit(build: RouteBuild, target: MatrixStop, matrix: TravelMatrix): Visit {
	const { travel, arrivesAt } = arrival(build, target, matrix);
	const windowStart = earliestServiceStart(arrivesAt, target.stop.timeWindows);
	let startsAt = arrivesAt;
	let lateSeconds = 0;
	if (windowStart === null) {
		lateSeconds = secondsLate(arrivesAt, target.stop.timeWindows);
	} else {
		startsAt = windowStart;
	}
	const departsAt = startsAt + serviceSecondsOf(target.stop);
	return { target, travel, arrivesAt, startsAt, departsAt, lateSeconds };
}

function arrival(
	build: RouteBuild,
	target: MatrixStop,
	matrix: TravelMatrix
): { travel: TravelEstimate; arrivesAt: EpochSeconds } {
	const travel = matrix[build.at][target.point];
	const arrivesAt = build.clock + travel.travelSeconds;
	return { travel, arrivesAt };
}

function returnsInTime(build: RouteBuild, point: number, departsAt: EpochSeconds, matrix: TravelMatrix): boolean {
	const limit = build.route.returnBy;
	if (typeof limit !== 'number') {
		return true;
	}
	const travelBack = matrix[point][build.end];
	const backAt = departsAt + travelBack.travelSeconds;
	return backAt <= limit;
}

/** Soonest service start first, then the shorter travel, then the shorter distance; a tie keeps the earlier stop. */
function comesFirst(candidate: Visit, best: Visit | null): boolean {
	if (best === null) {
		return true;
	}
	if (candidate.startsAt !== best.startsAt) {
		return candidate.startsAt < best.startsAt;
	}
	if (candidate.travel.travelSeconds !== best.travel.travelSeconds) {
		return candidate.travel.travelSeconds < best.travel.travelSeconds;
	}
	return candidate.travel.distanceMeters < best.travel.distanceMeters;
}

function takeFree(pool: MatrixStop[], target: MatrixStop, reasons: Map<string, TripPlanReason>): void {
	const index = pool.indexOf(target);
	pool.splice(index, 1);
	reasons.delete(target.stop.id);
}

function visit(build: RouteBuild, next: Visit, locked: boolean): void {
	const legIn = leg(build, next.target.stop.id, next.travel, next.arrivesAt);
	build.legs.push(legIn);
	const served = plannedStop(next, locked);
	build.stops.push(served);
	build.at = next.target.point;
	build.clock = next.departsAt;
	build.load = addExactLoads(build.load, next.target.load);
}

function plannedStop(next: Visit, locked: boolean): PlannedStop {
	return {
		stopId: next.target.stop.id,
		arrivesAt: next.arrivesAt,
		waitSeconds: next.startsAt - next.arrivesAt,
		startsAt: next.startsAt,
		departsAt: next.departsAt,
		locked
	};
}

function leg(build: RouteBuild, toStopId: string | null, travel: TravelEstimate, arrivesAt: EpochSeconds): TripLeg {
	return {
		fromStopId: lastStopId(build),
		toStopId,
		departsAt: build.clock,
		arrivesAt,
		distanceMeters: travel.distanceMeters,
		travelSeconds: travel.travelSeconds
	};
}

function lastStopId(build: RouteBuild): string | null {
	const last = build.stops[build.stops.length - 1];
	if (last) {
		return last.stopId;
	}
	return null;
}

/** A capacity excess is reported at each locked stop that carries some of the dimension over its limit. */
function recordLockedViolations(build: RouteBuild, placed: Visit): void {
	const stop = placed.target.stop;
	if (placed.lateSeconds > 0) {
		addViolation(build, TripPlanReason.TIME_WINDOW, stop.id, placed.lateSeconds, null);
	}
	const excesses = exactExcesses(build.load, build.capacity);
	for (const { dimension, excess } of excesses) {
		if (carries(stop, dimension)) {
			addViolation(build, TripPlanReason.CAPACITY, stop.id, excess, dimension);
		}
	}
}

function carries(stop: TripStop, dimension: string): boolean {
	const amount = loadAmount(stop.load, dimension);
	return amount > 0;
}

function addViolation(
	build: RouteBuild,
	reason: TripPlanReason,
	stopId: string | null,
	excess: number,
	dimension: string | null
): void {
	const broken: TripViolation = { reason, routeId: build.route.id, stopId, excess, dimension };
	build.violations.push(broken);
}

/** Adds the leg back to the end; a route without stops does not drive. */
function closeRoute(build: RouteBuild, matrix: TravelMatrix): PlannedRoute {
	if (build.stops.length === 0) {
		return plannedRoute(build, build.route.departsAt);
	}
	const travel = matrix[build.at][build.end];
	const returnsAt = build.clock + travel.travelSeconds;
	const legBack = leg(build, null, travel, returnsAt);
	build.legs.push(legBack);
	recordLateReturn(build, returnsAt);
	return plannedRoute(build, returnsAt);
}

function recordLateReturn(build: RouteBuild, returnsAt: EpochSeconds): void {
	const limit = build.route.returnBy;
	if (typeof limit !== 'number') {
		return;
	}
	const late = returnsAt - limit;
	if (late > 0) {
		addViolation(build, TripPlanReason.ROUTE_HOURS, null, late, null);
	}
}

function plannedRoute(build: RouteBuild, returnsAt: EpochSeconds): PlannedRoute {
	return {
		routeId: build.route.id,
		stops: build.stops,
		legs: build.legs,
		departsAt: build.route.departsAt,
		returnsAt,
		distanceMeters: sumOf(build.legs, (each) => each.distanceMeters),
		travelSeconds: sumOf(build.legs, (each) => each.travelSeconds),
		waitSeconds: sumOf(build.stops, (each) => each.waitSeconds),
		serviceSeconds: sumOf(build.stops, (each) => each.departsAt - each.startsAt),
		load: loadOfExact(build.load)
	};
}

function summarize(request: TripPlanRequest, layout: Layout, routes: PlannedRoute[]): TripPlan {
	return {
		routes,
		unplaced: unplacedStops(request, layout.reasons),
		violations: layout.routes.flatMap((build) => build.violations),
		distanceMeters: sumOf(routes, (route) => route.distanceMeters),
		travelSeconds: sumOf(routes, (route) => route.travelSeconds),
		waitSeconds: sumOf(routes, (route) => route.waitSeconds)
	};
}

/** In the request's order. */
function unplacedStops(request: TripPlanRequest, reasons: Map<string, TripPlanReason>): UnplacedStop[] {
	const unplaced: UnplacedStop[] = [];
	for (const stop of request.stops) {
		const reason = reasons.get(stop.id);
		if (reason) {
			unplaced.push({ stopId: stop.id, reason });
		}
	}
	return unplaced;
}

function sumOf<T>(items: readonly T[], value: (item: T) => number): number {
	let total = 0;
	for (const item of items) {
		total += value(item);
	}
	return total;
}
