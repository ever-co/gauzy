import { of, throwError } from 'rxjs';
import { IEmployee, IUser } from '@gauzy/contracts';
import { EmployeesService } from '@gauzy/ui-core/core';
import { goalOwnerUser } from './goal-owner-user';

const user = (name: string) => ({ name, imageUrl: `/${name}.png` }) as IUser;
const employee = (id: string, value?: IUser) => ({ id, user: value }) as IEmployee;

/** An employee API that answers `answer` whichever employee is asked for. */
const api = (answer: IEmployee | null) => {
	const getEmployeeById = jest.fn(() => of(answer));
	return { getEmployeeById, service: { getEmployeeById } as unknown as EmployeesService };
};

describe('goalOwnerUser', () => {
	it('takes the user read with the owner, without a request', async () => {
		const { getEmployeeById, service } = api(employee('caller', user('Caller')));

		await expect(goalOwnerUser(employee('owner', user('Owner')), service)).resolves.toEqual(user('Owner'));
		expect(getEmployeeById).not.toHaveBeenCalled();
	});

	it('reads the user of an owner that came without one', async () => {
		const { getEmployeeById, service } = api(employee('owner', user('Owner')));

		await expect(goalOwnerUser(employee('owner'), service)).resolves.toEqual(user('Owner'));
		expect(getEmployeeById).toHaveBeenCalledWith('owner', ['user']);
	});

	it("does not take the caller's own record for the owner's", async () => {
		const { service } = api(employee('caller', user('Caller')));

		await expect(goalOwnerUser(employee('owner'), service)).resolves.toBeUndefined();
	});

	it.each([
		['no owner', null, employee('caller', user('Caller'))],
		['an owner without a user', employee('owner'), employee('owner')],
		['an owner that is not found', employee('owner'), null]
	])('answers nothing for %s', async (_, owner, answer) => {
		await expect(goalOwnerUser(owner, api(answer).service)).resolves.toBeUndefined();
	});

	it('answers nothing when the read is refused', async () => {
		const service = {
			getEmployeeById: () => throwError(() => new Error('403'))
		} as unknown as EmployeesService;

		await expect(goalOwnerUser(employee('owner'), service)).resolves.toBeUndefined();
	});
});
