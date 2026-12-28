import { firstValueFrom } from 'rxjs';
import { IEmployee, IUser } from '@gauzy/contracts';
import { EmployeesService } from '@gauzy/ui-core/core';

/**
 * The user behind the owner of an objective or a key result, for their name and picture: the one read with the
 * owner, else the one the employee API answers.
 *
 * A caller who may not read other employees is answered their own record, whichever employee was asked for: an
 * answer for anyone but the owner is dropped, so nobody is shown as the owner in their place.
 *
 * @param owner The owning employee, if there is one.
 * @param employeeService Reads the owner that came without a user.
 * @returns The owner's user, or `undefined` when there is none, or it cannot be read.
 */
export async function goalOwnerUser(
	owner: IEmployee | null | undefined,
	employeeService: EmployeesService
): Promise<IUser | undefined> {
	if (!owner?.id || owner.user) {
		return owner?.user;
	}
	// The read can fail, or be refused: the details then leave the owner out.
	const employee = await firstValueFrom(employeeService.getEmployeeById(owner.id, ['user'])).catch(() => null);
	return employee?.id === owner.id ? employee.user : undefined;
}
