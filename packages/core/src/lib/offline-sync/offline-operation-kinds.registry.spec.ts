import { IOfflineOperationKind, OfflineOperationOutcome } from '@gauzy/contracts';
import { OfflineOperationKindRegistry } from './offline-operation-kinds.registry';

/** A kind as a feature declares it, with one member replaced when a case needs it. */
function kindOf(overrides: Partial<IOfflineOperationKind> = {}): IOfflineOperationKind {
	return {
		kind: 'manufacturing.card.start',
		ownerType: 'manufacturing.operation_card',
		permissions: ['MANUFACTURING_OPERATIONS_WORK'],
		resolvePermissions: ['MANUFACTURING_OPERATIONS_SUPERVISE'],
		apply: async () => ({ outcome: OfflineOperationOutcome.APPLIED }),
		...overrides
	};
}

describe('OfflineOperationKindRegistry', () => {
	let registry: OfflineOperationKindRegistry;

	beforeEach(() => {
		registry = new OfflineOperationKindRegistry();
	});

	it('finds a registered kind, and nothing for a kind no feature registered', () => {
		const start = kindOf();
		const capture = kindOf({ kind: 'lot-serial.capture', ownerType: 'warehouse_task' });

		registry.register(start);
		registry.register(capture);

		expect(registry.find('manufacturing.card.start')).toBe(start);
		expect(registry.find('quality.reading-set')).toBeUndefined();
		expect(registry.all()).toEqual([start, capture]);
	});

	it('accepts the same declaration twice, and refuses a second declaration of a registered kind', () => {
		const start = kindOf();
		registry.register(start);

		expect(() => registry.register(start)).not.toThrow();
		expect(() => registry.register(kindOf())).toThrow('already registered');
		expect(registry.all()).toEqual([start]);
	});

	it('accepts a kind whose permission check is its own handler, with no permission listed', () => {
		const state = kindOf({ kind: 'field_service.visit.state', ownerType: 'field_service.visit', permissions: [] });

		expect(() => registry.register(state)).not.toThrow();
	});

	it.each([
		['a kind with one segment', { kind: 'pick' }],
		['a kind in upper case', { kind: 'Warehouse.Pick' }],
		['a kind longer than the column', { kind: `warehouse.${'a'.repeat(40)}` }],
		['an owner type longer than the column', { ownerType: `warehouse_${'a'.repeat(30)}` }],
		['no permission list', { permissions: undefined }],
		['no resolve permission', { resolvePermissions: [] }],
		['an empty permission', { permissions: [''] }],
		['a permission list with an empty slot', { permissions: new Array<string>(1) }],
		['a resolve permission list with an empty slot', { resolvePermissions: new Array<string>(1) }],
		['no apply handler', { apply: undefined }],
		[
			'a resolve handler that is not a function',
			{ resolve: 'resolve' as unknown as IOfflineOperationKind['resolve'] }
		]
	])('refuses %s', (_case, overrides) => {
		expect(() => registry.register(kindOf(overrides as Partial<IOfflineOperationKind>))).toThrow();
		expect(registry.all()).toEqual([]);
	});

	it.each([
		['no declaration', undefined],
		['an empty declaration', null]
	])('refuses %s', (_case, declaration) => {
		expect(() => registry.register(declaration as unknown as IOfflineOperationKind)).toThrow(
			'must be declared as an object'
		);
		expect(registry.all()).toEqual([]);
	});
});
