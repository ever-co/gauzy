import { FactoryProvider, Type } from '@nestjs/common';
import { IPersonalDataHandler } from '@gauzy/contracts';
import { assertDistinctNames, boundImplementations, MultiPortBinding, provideMultiPort } from '../core/multi-port';

/**
 * Where the installation keeps personal data, and how each place finds, exports and erases what it holds of a person.
 *
 * A package declares its handlers in one of two ways, and whoever answers a privacy request reads both through
 * {@link personalDataHandlersOf}: it registers them itself ({@link registerPersonalDataHandlers}), or the installation
 * binds them to this token. Declaring a handler reads and erases nothing: it is only called for a privacy request.
 */
export const PERSONAL_DATA_HANDLERS = Symbol('PERSONAL_DATA_HANDLERS');

/** What is bound to {@link PERSONAL_DATA_HANDLERS}: one handler, or a list of them. */
export type PersonalDataHandlers = MultiPortBinding<IPersonalDataHandler>;

/** The handlers registered in this process, in order. */
const registeredHandlers = new Set<IPersonalDataHandler>();

/** @throws Error when a handler names no kind of person, or when two share a key: a request keeps its steps by it. */
function assertDeclared(handlers: readonly IPersonalDataHandler[]): void {
	for (const handler of handlers) {
		if (!handler.key || !handler.subjectKinds?.length) {
			throw new Error(
				`The personal data handler "${handler.key}" of "${handler.recordType}" needs a key and at least one kind of subject.`
			);
		}
	}
	assertDistinctNames(
		handlers,
		(handler) => handler.key,
		(key) => `Two personal data handlers share the key "${key}".`
	);
}

/**
 * Registers the handlers of a package, once they are built: from the `onModuleInit` of the module that provides them.
 *
 * @param handlers The handlers.
 * @returns Takes them back, for the `onModuleDestroy` of the same module.
 * @throws Error when a handler names no key or no kind of person, or when its key is taken. None is registered then.
 */
export function registerPersonalDataHandlers(handlers: readonly IPersonalDataHandler[]): () => void {
	// The list is the caller's: what is taken back is what was registered, whatever became of it since.
	const registered = [...handlers];
	assertDeclared([...registeredHandlers, ...registered]);
	registered.forEach((handler) => registeredHandlers.add(handler));
	return () => registered.forEach((handler) => registeredHandlers.delete(handler));
}

/**
 * Every handler of the installation: the registered ones, then the bound ones.
 *
 * @param bound What is bound to {@link PERSONAL_DATA_HANDLERS}, if anything.
 * @returns The handlers; none when no package declares one.
 * @throws Error when a bound handler names no key or no kind of person, or when two handlers share a key.
 */
export function personalDataHandlersOf(bound?: PersonalDataHandlers | null): IPersonalDataHandler[] {
	const handlers = [...new Set([...registeredHandlers, ...boundImplementations(bound)])];
	assertDeclared(handlers);
	return handlers;
}

/**
 * Binds the handlers of several packages to {@link PERSONAL_DATA_HANDLERS} at once, where an installation joins the
 * packages it runs (`apps/api/src/plugin-composition.ts`); each class is a provider of its own package.
 */
export function providePersonalDataHandlers(
	handlers: Type<IPersonalDataHandler>[]
): FactoryProvider<IPersonalDataHandler[]> {
	return provideMultiPort(PERSONAL_DATA_HANDLERS, handlers, (bound) => {
		assertDeclared(bound);
		return bound;
	});
}
