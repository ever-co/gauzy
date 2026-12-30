import '../core/entities/internal';

import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { ID, IUser, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud/tenant-aware-crud.service';
import {
	asTenantUser,
	createTenantFixture,
	ITenantFixture
} from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { AppointmentEmployeesService } from './appointment-employees.service';

interface IStoredAppointment {
	id: ID;
	tenantId: ID;
	organizationId: ID;
	employeeId: ID | null;
	createdByUserId: ID | null;
}

/**
 * An invitation shows its employee the appointment and has them told of its changes, so it is filed by whoever may
 * change that appointment, or by whoever booked it. `POST` and `PUT /appointment-employees` and their GraphQL twins
 * took any appointment of the tenant.
 */
describe('AppointmentEmployeesService: who may invite to an appointment', () => {
	const OWN_EMPLOYEE = randomUUID();
	const COLLEAGUE = randomUUID();
	const INVITATION = randomUUID();

	let caller: ITenantFixture;
	let appointments: IStoredAppointment[];
	let service: AppointmentEmployeesService;
	let create: jest.SpyInstance;
	let update: jest.SpyInstance;
	let restore: () => void;

	const stored = (values: Partial<IStoredAppointment> = {}): IStoredAppointment => {
		const appointment = {
			id: randomUUID(),
			tenantId: caller.tenantId,
			organizationId: caller.organizationId,
			employeeId: COLLEAGUE,
			createdByUserId: randomUUID(),
			...values
		};
		appointments.push(appointment);
		return appointment;
	};

	const actAs = (employeeId?: ID, permissions: PermissionsEnum[] = []) => {
		caller = createTenantFixture({ user: { employeeId } as IUser });
		({ restore } = asTenantUser(caller, { permissions }));
	};

	beforeEach(() => {
		appointments = [];
		const find = async (_entity: unknown, options: { where: { id: FindOperator<ID>; tenantId: ID } }) => {
			const ids = options.where.id.value as unknown as ID[];
			return appointments.filter(({ id, tenantId }) => ids.includes(id) && tenantId === options.where.tenantId);
		};
		service = new AppointmentEmployeesService({ manager: { find } } as never, {} as never);
		create = jest.spyOn(TenantAwareCrudService.prototype, 'create').mockResolvedValue({ id: INVITATION } as never);
		update = jest.spyOn(TenantAwareCrudService.prototype, 'update').mockResolvedValue({ affected: 1 } as never);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
	});

	afterEach(() => {
		restore?.();
		jest.restoreAllMocks();
	});

	describe('filing an invitation', () => {
		it("refuses an employee who names a colleague's appointment", async () => {
			actAs(OWN_EMPLOYEE);
			const { id } = stored();

			await expect(service.create({ appointmentId: id, employeeId: OWN_EMPLOYEE })).rejects.toThrow(NotFoundException);
			expect(create).not.toHaveBeenCalled();
		});

		it.each([
			['its relation id', (id: ID) => ({ employeeAppointmentId: id })],
			['its relation', (id: ID) => ({ employeeAppointment: { id } })]
		])("refuses a colleague's appointment named by %s beside one's own", async (_name, naming) => {
			actAs(OWN_EMPLOYEE);
			const own = stored({ employeeId: OWN_EMPLOYEE });
			const { id } = stored();

			await expect(service.create({ appointmentId: own.id, ...naming(id) })).rejects.toThrow(NotFoundException);
			expect(create).not.toHaveBeenCalled();
		});

		it.each([
			['an unknown appointment', randomUUID()],
			['a value that is no id', 'not-an-id']
		])('refuses %s', async (_name, appointmentId) => {
			actAs(OWN_EMPLOYEE);

			await expect(service.create({ appointmentId })).rejects.toThrow(NotFoundException);
			expect(create).not.toHaveBeenCalled();
		});

		it('refuses a caller who acts for others outside their organization', async () => {
			actAs(undefined, [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE]);
			const { id } = stored({ organizationId: randomUUID() });

			await expect(service.create({ appointmentId: id, employeeId: COLLEAGUE })).rejects.toThrow(NotFoundException);
			expect(create).not.toHaveBeenCalled();
		});

		it('CONTROL: the calendar invites to an appointment of its own employee, sent whole', async () => {
			actAs(OWN_EMPLOYEE);
			const appointment = stored({ employeeId: OWN_EMPLOYEE });
			const invitation = {
				employeeId: COLLEAGUE,
				appointmentId: appointment.id,
				employeeAppointment: { ...appointment }
			};

			await service.create(invitation as never);
			expect(create).toHaveBeenCalledWith(invitation);
		});

		it('CONTROL: a caller who acts for others invites to any appointment of their organization', async () => {
			actAs(undefined, [PermissionsEnum.CHANGE_SELECTED_EMPLOYEE]);
			const { id } = stored();

			await service.create({ appointmentId: id, employeeId: COLLEAGUE });
			expect(create).toHaveBeenCalledTimes(1);
		});

		it("CONTROL: whoever booked on a colleague's calendar files the invitations of that booking", async () => {
			actAs();
			const { id } = stored({ createdByUserId: caller.user.id });

			await service.create({ appointmentId: id, employeeId: COLLEAGUE });
			expect(create).toHaveBeenCalledTimes(1);
		});
	});

	describe('changing an invitation', () => {
		const storedInvitation = (appointmentId: ID) =>
			jest.spyOn(service, 'findOneByIdString').mockResolvedValue({ id: INVITATION, appointmentId } as never);

		it("refuses to move one's own invitation to a colleague's appointment", async () => {
			actAs(OWN_EMPLOYEE);
			storedInvitation(stored({ employeeId: OWN_EMPLOYEE }).id);
			const { id } = stored();

			await expect(service.update(INVITATION, { appointmentId: id })).rejects.toThrow(NotFoundException);
			expect(update).not.toHaveBeenCalled();
		});

		it('CONTROL: an invitee sends their invitation back with the appointment it already names', async () => {
			actAs(OWN_EMPLOYEE);
			const { id } = stored();
			storedInvitation(id);

			await service.update(INVITATION, { appointmentId: id });
			expect(update).toHaveBeenCalledWith(INVITATION, { appointmentId: id });
		});

		it('CONTROL: a change that names no appointment is written as before', async () => {
			actAs(OWN_EMPLOYEE);

			await service.update(INVITATION, { employeeId: OWN_EMPLOYEE });
			expect(update).toHaveBeenCalledWith(INVITATION, { employeeId: OWN_EMPLOYEE });
		});
	});
});
