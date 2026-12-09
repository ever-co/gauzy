import { NEAREST_NEIGHBOR_PLANNER_KEY, NearestNeighborPlanner } from './planner/nearest-neighbor-planner';
import { RoutePlanner, RoutePlannerContext } from './route-planner.contract';
import { RoutePlannerRegistry, getRoutePlannerRegistry } from './route-planner.registry';
import { STRAIGHT_LINE_TRAVEL_TIME_KEY, StraightLineTravelTimeProvider } from './travel-time/straight-line.provider';
import { TravelMatrix, TravelTimeProvider } from './travel-time/travel-time.provider';
import { GeoPoint, TripPlan, TripPlanRequest } from './trip.types';

const T0 = 1_800_000_000;
const depot: GeoPoint = { latitude: 0, longitude: 0 };
const acmeStore: GeoPoint = { latitude: 0, longitude: 0.01 };

const oneStop: TripPlanRequest = {
	routes: [{ id: 'van-1', start: depot, departsAt: T0 }],
	stops: [{ id: 'acme-store', location: acmeStore }],
	averageSpeedKmh: 36
};

/** A travel-time provider that knows the roads: every trip between two different points takes 5 km and 10 minutes. */
function roadProvider(key: string): TravelTimeProvider {
	return {
		key,
		matrix: jest.fn(async (points: readonly GeoPoint[]): Promise<TravelMatrix> =>
			points.map((from, row) =>
				points.map((to, column) => {
					if (row === column) {
						return { distanceMeters: 0, travelSeconds: 0 };
					}
					return { distanceMeters: 5_000, travelSeconds: 600 };
				})
			)
		)
	};
}

const emptyPlan: TripPlan = {
	routes: [],
	unplaced: [],
	violations: [],
	distanceMeters: 0,
	travelSeconds: 0,
	waitSeconds: 0
};

function plannerKeyed(key: string): RoutePlanner {
	return { key, plan: jest.fn(async () => emptyPlan) };
}

describe('RoutePlannerRegistry', () => {
	let registry: RoutePlannerRegistry;

	beforeEach(() => {
		registry = new RoutePlannerRegistry();
	});

	it('plans with the built-in planner and straight-line travel times when nothing is registered', async () => {
		const result = await registry.plan(oneStop);
		const direct = await new NearestNeighborPlanner().plan(oneStop, {
			travelTimes: new StraightLineTravelTimeProvider()
		});

		expect(registry.resolvePlanner()).toBeInstanceOf(NearestNeighborPlanner);
		expect(registry.resolveTravelTimeProvider()).toBeInstanceOf(StraightLineTravelTimeProvider);
		expect(result).toEqual({
			...direct,
			plannerKey: NEAREST_NEIGHBOR_PLANNER_KEY,
			travelTimeProviderKey: STRAIGHT_LINE_TRAVEL_TIME_KEY
		});
		expect(registry.plannerKeys()).toEqual([]);
		expect(registry.travelTimeProviderKeys()).toEqual([]);
	});

	it('uses a registered travel-time provider over the straight-line one', async () => {
		const roads = roadProvider('acme-roads');
		registry.registerTravelTimeProvider(roads);

		const result = await registry.plan(oneStop);

		expect(result.travelTimeProviderKey).toBe('acme-roads');
		expect(result.plannerKey).toBe(NEAREST_NEIGHBOR_PLANNER_KEY);
		expect(roads.matrix).toHaveBeenCalledWith([depot, depot, acmeStore], { averageSpeedKmh: 36 });
		expect(result.distanceMeters).toBe(10_000);
		expect(result.routes[0].returnsAt).toBe(T0 + 1_200);
	});

	it('uses a registered planner over the built-in one, handing it the chosen travel-time provider', async () => {
		const optimizer = plannerKeyed('acme-optimizer');
		const roads = roadProvider('acme-roads');
		registry.registerPlanner(optimizer);
		registry.registerTravelTimeProvider(roads);

		const result = await registry.plan(oneStop);

		expect(result).toEqual({ ...emptyPlan, plannerKey: 'acme-optimizer', travelTimeProviderKey: 'acme-roads' });
		expect(optimizer.plan).toHaveBeenCalledWith(oneStop, { travelTimes: roads } satisfies RoutePlannerContext);
	});

	it('gives the entry a run asks for by key, and the first registered when it names none', () => {
		const first = roadProvider('acme-roads');
		const second = roadProvider('marie-roads');
		registry.registerTravelTimeProvider(first);
		registry.registerTravelTimeProvider(second);

		expect(registry.resolveTravelTimeProvider('marie-roads')).toBe(second);
		expect(registry.resolveTravelTimeProvider()).toBe(first);
		expect(registry.resolveTravelTimeProvider(null)).toBe(first);
		expect(registry.travelTimeProviderKeys()).toEqual(['acme-roads', 'marie-roads']);
	});

	it('falls back to the built-in entries for a key that is not registered, and names them in the result', async () => {
		registry.registerPlanner(plannerKeyed('acme-optimizer'));
		registry.registerTravelTimeProvider(roadProvider('acme-roads'));

		const result = await registry.plan(oneStop, {
			plannerKey: 'removed-optimizer',
			travelTimeProviderKey: 'removed-roads'
		});

		expect(result.plannerKey).toBe(NEAREST_NEIGHBOR_PLANNER_KEY);
		expect(result.travelTimeProviderKey).toBe(STRAIGHT_LINE_TRAVEL_TIME_KEY);
	});

	it('gives the built-in entries under their own keys even when others are registered', () => {
		registry.registerPlanner(plannerKeyed('acme-optimizer'));
		registry.registerTravelTimeProvider(roadProvider('acme-roads'));

		expect(registry.resolvePlanner(NEAREST_NEIGHBOR_PLANNER_KEY)).toBeInstanceOf(NearestNeighborPlanner);
		expect(registry.resolveTravelTimeProvider(STRAIGHT_LINE_TRAVEL_TIME_KEY)).toBeInstanceOf(
			StraightLineTravelTimeProvider
		);
	});

	it('accepts the same entry twice, and refuses another one under a taken key', () => {
		const roads = roadProvider('acme-roads');
		registry.registerTravelTimeProvider(roads);
		registry.registerTravelTimeProvider(roads);

		expect(registry.travelTimeProviderKeys()).toEqual(['acme-roads']);
		expect(() => registry.registerTravelTimeProvider(roadProvider('acme-roads'))).toThrow(
			'A travel-time provider is already registered as acme-roads.'
		);
		expect(() => registry.registerPlanner(plannerKeyed('acme-optimizer'))).not.toThrow();
		expect(() => registry.registerPlanner(plannerKeyed('acme-optimizer'))).toThrow(
			'A route planner is already registered as acme-optimizer.'
		);
	});

	it('refuses a blank key and the keys of the built-in entries', () => {
		expect(() => registry.registerPlanner(plannerKeyed(' '))).toThrow('A route planner needs a key.');
		expect(() => registry.registerPlanner(plannerKeyed(NEAREST_NEIGHBOR_PLANNER_KEY))).toThrow(
			'The route planner key nearest-neighbor belongs to the built-in one.'
		);
		expect(() => registry.registerTravelTimeProvider(roadProvider(STRAIGHT_LINE_TRAVEL_TIME_KEY))).toThrow(
			'The travel-time provider key straight-line belongs to the built-in one.'
		);
	});

	it('goes back to the built-in entries once a plugin unregisters its own', () => {
		registry.registerPlanner(plannerKeyed('acme-optimizer'));
		registry.registerTravelTimeProvider(roadProvider('acme-roads'));

		registry.unregisterPlanner('acme-optimizer');
		registry.unregisterTravelTimeProvider('acme-roads');

		expect(registry.resolvePlanner()).toBeInstanceOf(NearestNeighborPlanner);
		expect(registry.resolveTravelTimeProvider()).toBeInstanceOf(StraightLineTravelTimeProvider);
	});

	it('shares one registry across the process', () => {
		expect(getRoutePlannerRegistry()).toBe(getRoutePlannerRegistry());
		expect(getRoutePlannerRegistry()).toBeInstanceOf(RoutePlannerRegistry);
	});
});
