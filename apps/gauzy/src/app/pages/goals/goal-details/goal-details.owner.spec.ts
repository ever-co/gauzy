import { of } from 'rxjs';
import { GoalDetailsComponent } from './goal-details.component';

/** The owner in the objective's header, on a bare instance: no template or DI is needed. */
describe('GoalDetailsComponent — the owner', () => {
	/** Opens an objective owned by employee `owner`, read without its user; the employee API answers `answer`. */
	const open = async (answer: object) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(GoalDetailsComponent.prototype);
		Object.assign(component, {
			goal: { id: 'g-1', ownerEmployee: { id: 'owner' }, organization: { name: 'Organization' } },
			employeeService: { getEmployeeById: jest.fn(() => of(answer)) },
			loadComments: jest.fn(async () => true)
		});
		await component.ngOnInit();
		return component;
	};

	it('is read when the objective came without it', async () => {
		const component = await open({ id: 'owner', user: { name: 'Owner', imageUrl: '/owner.png' } });

		expect(component.employeeService.getEmployeeById).toHaveBeenCalledWith('owner', ['user']);
		expect([component.ownerName, component.src]).toEqual(['Owner', '/owner.png']);
	});

	it('is shown at once when the objective came with their user', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(GoalDetailsComponent.prototype);
		Object.assign(component, {
			goal: { id: 'g-2', ownerEmployee: { id: 'owner', user: { name: 'Owner', imageUrl: '/owner.png' } } },
			employeeService: { getEmployeeById: jest.fn() },
			loadComments: jest.fn(async () => true),
			ownerName: 'The last owner',
			initialized: true
		});

		component.ngOnChanges({ goal: { previousValue: { id: 'g-2' }, firstChange: false } });

		expect([component.ownerName, component.src]).toEqual(['Owner', '/owner.png']);
		expect(component.employeeService.getEmployeeById).not.toHaveBeenCalled();
	});

	it('is left empty, not named after the caller, when the API answers the caller instead', async () => {
		const component = await open({ id: 'caller', user: { name: 'Caller', imageUrl: '/caller.png' } });

		expect(component.employeeService.getEmployeeById).toHaveBeenCalledTimes(1);
		expect([component.ownerName, component.src]).toEqual([undefined, undefined]);
		expect(component.loadComments).toHaveBeenCalledTimes(1);
	});
});
