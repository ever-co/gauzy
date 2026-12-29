import { FactoryProvider, InjectionToken, Type } from '@nestjs/common';

/** What is bound to a port several packages may answer: one implementation, or a list of them. */
export type MultiPortBinding<T> = T | T[];

/**
 * @param bound What is bound to the port, if anything.
 * @returns The bound implementations, in order; none when nothing is bound.
 */
export function boundImplementations<T>(bound: MultiPortBinding<T> | null | undefined): T[] {
	if (!bound) {
		return [];
	}
	if (Array.isArray(bound)) {
		return bound.filter(Boolean);
	}
	return [bound];
}

/**
 * Refuses a list in which two implementations carry one name: which of them answers would depend on their order.
 *
 * @param implementations The implementations.
 * @param nameOf The name of one.
 * @param refusal The message for a name that is taken twice.
 * @throws Error when two implementations share a name.
 */
export function assertDistinctNames<T>(
	implementations: readonly T[],
	nameOf: (implementation: T) => string,
	refusal: (name: string) => string
): void {
	const names = new Set<string>();
	for (const implementation of implementations) {
		const name = nameOf(implementation);
		if (names.has(name)) {
			throw new Error(refusal(name));
		}
		names.add(name);
	}
}

/**
 * Binds the implementations of several packages to one port, where an installation joins the packages it runs
 * (`apps/api/src/plugin-composition.ts`); each class is a provider of its own package.
 *
 * @param token The port.
 * @param implementations The classes that answer it.
 * @param read Checks the list and returns it; what it throws stops the boot.
 * @returns The provider.
 */
export function provideMultiPort<T>(
	token: InjectionToken,
	implementations: Type<T>[],
	read: (bound: T[]) => T[]
): FactoryProvider<T[]> {
	return {
		provide: token,
		useFactory: (...instances: T[]) => read(instances),
		inject: implementations
	};
}
