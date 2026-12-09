import {
	IOfflineOperationDecision,
	IOfflineOperationKind,
	IOfflineOperationKindRegistry,
	OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH,
	OFFLINE_CLIENT_OPERATION_ID_MIN_LENGTH,
	OfflineExceptionStatus,
	OfflineOperationOutcome
} from './offline-sync.model';

describe('the offline sync contract', () => {
	it('keeps the outcome and status values a device stores in its queue', () => {
		expect(Object.values(OfflineOperationOutcome)).toEqual([
			'APPLIED',
			'DUPLICATE',
			'EXCEPTION',
			'REFUSED',
			'RETRY'
		]);
		expect(Object.values(OfflineExceptionStatus)).toEqual(['OPEN', 'RESOLVED']);
	});

	it('accepts a client operation id as long as a generated uuid', () => {
		const uuidLength = '0a8f3c2e-4b1d-4e6f-9a7b-2c5d8e1f0a3b'.length;

		expect(uuidLength).toBeGreaterThanOrEqual(OFFLINE_CLIENT_OPERATION_ID_MIN_LENGTH);
		expect(uuidLength).toBeLessThanOrEqual(OFFLINE_CLIENT_OPERATION_ID_MAX_LENGTH);
	});

	it('lets a feature register a kind with its own payload type', () => {
		interface IPickPayload {
			binId: string;
			quantity: number;
		}
		const registered: IOfflineOperationKind[] = [];
		const registry: IOfflineOperationKindRegistry = {
			register: (kind) => {
				registered.push(kind);
			}
		};
		const pick: IOfflineOperationKind<IPickPayload> = {
			kind: 'warehouse.pick',
			ownerType: 'warehouse_task',
			permissions: ['WAREHOUSE_TASKS_WORK'],
			resolvePermissions: ['WAREHOUSE_TASKS_ASSIGN'],
			apply: async ({ payload }): Promise<IOfflineOperationDecision> => {
				if (payload.quantity > 0) {
					return { outcome: OfflineOperationOutcome.APPLIED, result: { picked: payload.quantity } };
				}
				return { outcome: OfflineOperationOutcome.EXCEPTION, reason: 'BIN_EMPTY', choices: ['SHORT_PICK'] };
			}
		};

		registry.register(pick);

		expect(registered).toEqual([pick]);
	});
});
