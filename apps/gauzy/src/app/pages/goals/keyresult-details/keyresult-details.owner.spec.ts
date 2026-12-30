import { of, Subject } from 'rxjs';
import { KeyResultDeadlineEnum, KeyResultTypeEnum } from '@gauzy/contracts';
import { KeyResultDetailsComponent } from './keyresult-details.component';

/** The owner in a key result's details, on a bare instance: no template or DI is needed. */
describe('KeyResultDetailsComponent — the owner', () => {
	const older = { id: 'u-1', createdAt: '2026-12-01T08:00:00Z' };
	const newer = { id: 'u-2', createdAt: '2026-12-02T08:00:00Z' };

	/** Opens a key result of an ended time frame, owned by `owner`; the employee API answers `answer`. */
	const open = async (owner: object | null, answer: object | null) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(KeyResultDetailsComponent.prototype);
		Object.assign(component, {
			keyResult: {
				id: 'kr-1',
				type: KeyResultTypeEnum.NUMERICAL,
				deadline: KeyResultDeadlineEnum.NO_CUSTOM_DEADLINE,
				goal: { deadline: 'Q1-2020' },
				updates: [older, newer],
				owner
			},
			keyResultDeadlineEnum: KeyResultDeadlineEnum,
			isUpdatable: true,
			loading: true,
			store: {
				selectedOrganization: { id: 'org-1', tenantId: 'tenant-1' },
				user$: of({ id: 'user-1' }),
				hasPermission: () => true
			},
			employeeService: { getEmployeeById: jest.fn(() => of(answer)) },
			goalSettingsService: {
				getAllTimeFrames: jest.fn(async () => ({ items: [{ startDate: '2020-01-01', endDate: '2020-03-31' }] }))
			},
			_ngDestroy$: new Subject<void>()
		});
		await component.ngOnInit();
		return component;
	};

	/** The updates, newest first, and the deadline check are there whoever the owner is. */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const expectLoaded = (component: any) => {
		expect(component.updates).toEqual([newer, older]);
		expect(component.goalSettingsService.getAllTimeFrames).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'Q1-2020' })
		);
		expect(component.isUpdatable).toBe(false);
		expect(component.loading).toBe(false);
	};

	it('is read when the key result came without its user', async () => {
		const component = await open({ id: 'owner' }, { id: 'owner', user: { name: 'Owner', imageUrl: '/owner.png' } });

		expect([component.ownerName, component.src]).toEqual(['Owner', '/owner.png']);
		expectLoaded(component);
	});

	it('is the one read with the key result, for a caller the API would answer themselves', async () => {
		const component = await open(
			{ id: 'owner', user: { name: 'Owner', imageUrl: '/owner.png' } },
			{ id: 'caller', user: { name: 'Caller', imageUrl: '/caller.png' } }
		);

		expect([component.ownerName, component.src]).toEqual(['Owner', '/owner.png']);
		expectLoaded(component);
	});

	it('is left empty, not named after the caller, when the API answers the caller instead', async () => {
		const component = await open(
			{ id: 'owner' },
			{ id: 'caller', user: { name: 'Caller', imageUrl: '/caller.png' } }
		);

		expect([component.ownerName, component.src]).toEqual([undefined, undefined]);
		expectLoaded(component);
	});

	it.each([
		['the key result has no owner', null, null],
		['the owner has no user', { id: 'owner' }, { id: 'owner', user: null }]
	])('is left empty, with the details still loaded, when %s', async (_, owner, answer) => {
		const component = await open(owner, answer);

		expect([component.ownerName, component.src]).toEqual([undefined, undefined]);
		expectLoaded(component);
	});
});
