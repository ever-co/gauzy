import { Injectable, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { FindOptionsWhere, In, UpdateResult } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { IPartialEntity } from '../core/crud/icrud.service';
import { isWithinOrganizationBoundary } from '../core/crud/organization-boundary';
import { EmployeeAppointment } from '../core/entities/internal';
import { isCallerAuthor } from '../shared/ownership';
import { TenantAwareCrudService } from './../core/crud/tenant-aware-crud.service';
import { TypeOrmAppointmentEmployeeRepository } from './repository/type-orm-appointment-employee.repository';
import { MikroOrmAppointmentEmployeeRepository } from './repository/mikro-orm-appointment-employee.repository';
import { AppointmentEmployee } from './appointment-employees.entity';

@Injectable()
export class AppointmentEmployeesService extends TenantAwareCrudService<AppointmentEmployee> {
	constructor(
		typeOrmAppointmentEmployeeRepository: TypeOrmAppointmentEmployeeRepository,
		mikroOrmAppointmentEmployeeRepository: MikroOrmAppointmentEmployeeRepository
	) {
		super(typeOrmAppointmentEmployeeRepository, mikroOrmAppointmentEmployeeRepository);
	}

	/**
	 * An invitation is its employee's, as the appointment it invites them to: a caller who may not act for other
	 * employees and has no employee record (a viewer, a candidate) reads, edits and deletes none, rather than every
	 * employee's through the tenant-wide default (`GET /appointment-employees/employee-appointments/:employeeId` listed
	 * any employee's appointments with them).
	 */
	protected override findConditionsWithoutOwnEmployee(): FindOptionsWhere<AppointmentEmployee> {
		return this.neverMatchingEmployeeCondition();
	}

	/** Files an invitation to an appointment the caller may invite to (see {@link assertMayInviteTo}). */
	public async create(entity: IPartialEntity<AppointmentEmployee>): Promise<AppointmentEmployee> {
		await this.assertMayInviteTo(namedAppointmentIds(entity));
		return await super.create(entity);
	}

	/** Changes an invitation. One moved to another appointment follows the rule filing it there follows. */
	public async update(
		id: string | FindOptionsWhere<AppointmentEmployee>,
		partialEntity: QueryDeepPartialEntity<AppointmentEmployee>
	): Promise<AppointmentEmployee | UpdateResult> {
		const named = namedAppointmentIds(partialEntity);
		if (named.length) {
			const stored = typeof id === 'string' ? namedAppointmentIds(await this.findOneByIdString(id)) : [];
			await this.assertMayInviteTo(named.filter((appointmentId) => !stored.includes(appointmentId)));
		}
		return await super.update(id, partialEntity);
	}

	/**
	 * An invitation shows its employee the appointment, and has them told of its changes, so it is filed by whoever may
	 * change the appointment: its employee, or a CHANGE_SELECTED_EMPLOYEE holder inside their organization. Whoever
	 * booked it may too: the booking page books on another employee's calendar, then files the invitations.
	 *
	 * Read through TypeORM whichever ORM serves the write, as the ownership checks of the CRUD base are.
	 *
	 * @param appointmentIds - The appointments the invitation names.
	 * @throws {NotFoundException} When one of them is not the caller's to invite to.
	 */
	private async assertMayInviteTo(appointmentIds: ID[]): Promise<void> {
		if (appointmentIds.length === 0) {
			return;
		}
		const readableIds = appointmentIds.filter((id) => isUUID(id));
		const appointments = await this.typeOrmRepository.manager.find(EmployeeAppointment, {
			where: { id: In(readableIds), tenantId: RequestContext.currentTenantId() },
			loadEagerRelations: false
		});
		const allowedIds = appointments.filter(mayInviteTo).map(({ id }) => String(id).toLowerCase());
		if (appointmentIds.some((id) => !allowedIds.includes(id))) {
			throw new NotFoundException('The requested record was not found');
		}
	}
}

function mayInviteTo({ createdByUserId, employeeId, organizationId }: EmployeeAppointment): boolean {
	if (isCallerAuthor({ userId: createdByUserId, employeeId })) {
		return true;
	}
	const actsForOthers = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);
	return actsForOthers && isWithinOrganizationBoundary(organizationId);
}

/** The appointments an invitation names, in lower case: by its relation, that relation's id, and its own key. */
function namedAppointmentIds(invitation: object | null | undefined): ID[] {
	const { employeeAppointment, employeeAppointmentId, appointmentId } = (invitation ?? {}) as Record<string, unknown>;
	const named = [relatedId(employeeAppointment), employeeAppointmentId, appointmentId].filter(Boolean);
	return [...new Set(named.map((id) => String(id).toLowerCase()))];
}

/** The id of a relation, stated as an object or as the id itself. */
function relatedId(relation: unknown): unknown {
	const isRecord = typeof relation === 'object' && relation !== null;
	if (!isRecord) {
		return relation;
	}
	return (relation as { id?: unknown }).id;
}
