import { NearestNeighborPlanner } from './planner/nearest-neighbor-planner';
import { RoutePlanner } from './route-planner.contract';
import { StraightLineTravelTimeProvider } from './travel-time/straight-line.provider';
import { TravelTimeProvider } from './travel-time/travel-time.provider';
import { TripPlanRequest, TripPlanResult } from './trip.types';

/** The planner and the travel-time provider a run asks for, by key. */
export interface RoutePlanSelection {
	plannerKey?: string | null;
	travelTimeProviderKey?: string | null;
}

interface Keyed {
	readonly key: string;
}

/** Entries by key, in registration order, in front of a built-in one. */
class KeyedRegistry<T extends Keyed> {
	private readonly entries = new Map<string, T>();

	constructor(
		private readonly kind: string,
		private readonly builtIn: T
	) {}

	/**
	 * Registering the same entry again is a no-op. A blank key, the built-in key, or a key another entry holds is
	 * refused, so two plugins never silently replace each other.
	 */
	register(entry: T): void {
		const key = entry.key;
		const blank = typeof key !== 'string' || key.trim() === '';
		if (blank) {
			throw new Error(`A ${this.kind} needs a key.`);
		}
		if (key === this.builtIn.key) {
			throw new Error(`The ${this.kind} key ${key} belongs to the built-in one.`);
		}
		const current = this.entries.get(key);
		const taken = current !== undefined && current !== entry;
		if (taken) {
			throw new Error(`A ${this.kind} is already registered as ${key}.`);
		}
		this.entries.set(key, entry);
	}

	unregister(key: string): void {
		this.entries.delete(key);
	}

	keys(): string[] {
		return [...this.entries.keys()];
	}

	/**
	 * The entry under the key; the first one registered when no key is given; the built-in one when nothing is
	 * registered or the key is not (a plugin removed since a plan was stored).
	 */
	resolve(key?: string | null): T {
		if (key) {
			return this.entries.get(key) ?? this.builtIn;
		}
		const first = this.entries.values().next();
		if (first.done) {
			return this.builtIn;
		}
		return first.value;
	}
}

/**
 * The route planners and travel-time providers of this process. A provider plugin registers its own when it starts;
 * without any, runs use the built-in planner and straight-line travel times, which need no outside service. Each
 * result names the planner and the provider that made it.
 */
export class RoutePlannerRegistry {
	private readonly planners = new KeyedRegistry<RoutePlanner>('route planner', new NearestNeighborPlanner());
	private readonly travelTimeProviders = new KeyedRegistry<TravelTimeProvider>(
		'travel-time provider',
		new StraightLineTravelTimeProvider()
	);

	registerPlanner(planner: RoutePlanner): void {
		this.planners.register(planner);
	}

	/** Removes a planner (a plugin that is shutting down). */
	unregisterPlanner(key: string): void {
		this.planners.unregister(key);
	}

	/** The registered planner keys, in registration order; the built-in planner is not listed. */
	plannerKeys(): string[] {
		return this.planners.keys();
	}

	registerTravelTimeProvider(provider: TravelTimeProvider): void {
		this.travelTimeProviders.register(provider);
	}

	/** Removes a travel-time provider (a plugin that is shutting down). */
	unregisterTravelTimeProvider(key: string): void {
		this.travelTimeProviders.unregister(key);
	}

	/** The registered provider keys, in registration order; the straight-line provider is not listed. */
	travelTimeProviderKeys(): string[] {
		return this.travelTimeProviders.keys();
	}

	resolvePlanner(key?: string | null): RoutePlanner {
		return this.planners.resolve(key);
	}

	resolveTravelTimeProvider(key?: string | null): TravelTimeProvider {
		return this.travelTimeProviders.resolve(key);
	}

	async plan(request: TripPlanRequest, selection: RoutePlanSelection = {}): Promise<TripPlanResult> {
		const planner = this.resolvePlanner(selection.plannerKey);
		const travelTimes = this.resolveTravelTimeProvider(selection.travelTimeProviderKey);
		const plan = await planner.plan(request, { travelTimes });
		return { ...plan, plannerKey: planner.key, travelTimeProviderKey: travelTimes.key };
	}
}

const processRegistry = new RoutePlannerRegistry();

/** The registry of this process: the one every plugin registers with and plans through. */
export function getRoutePlannerRegistry(): RoutePlannerRegistry {
	return processRegistry;
}
