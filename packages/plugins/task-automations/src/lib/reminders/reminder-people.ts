import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, FindOptionsWhere, IsNull } from 'typeorm';
import { ID, IReminderRecipient } from '@gauzy/contracts';
import { Employee } from '@gauzy/core';

/** The organization a reminder belongs to. */
export interface IReminderScope {
	readonly tenantId: ID;
	readonly organizationId: ID;
}

/** A person a notice reaches: a user, and their employee record in the organization. */
export interface IReminderPerson {
	readonly userId: ID;
	readonly employeeId: ID;
}

/**
 * The people reminders are for. The platform's notices are filed for employees, so a person is reminded through their
 * active employee record in the reminder's organization.
 */
@Injectable()
export class ReminderPeople {
	constructor(private readonly dataSource: DataSource) {}

	/** The person, or null when they have no active employee record in the organization. */
	async find(scope: IReminderScope, recipient: IReminderRecipient): Promise<IReminderPerson | null> {
		const { userId, employeeId } = recipient;
		if (!userId && !employeeId) {
			throw new BadRequestException('A reminder names the user or the employee it is for.');
		}
		const employee: FindOptionsWhere<Employee> = {
			tenantId: scope.tenantId,
			organizationId: scope.organizationId,
			isActive: true,
			...(employeeId ? { id: employeeId } : {}),
			...(userId ? { userId } : {})
		};
		const found = await this.dataSource.getRepository(Employee).findOne({
			where: [
				{ ...employee, isArchived: false },
				{ ...employee, isArchived: IsNull() }
			],
			select: { id: true, userId: true }
		});
		if (!found?.id || !found.userId) {
			return null;
		}
		return { userId: found.userId, employeeId: found.id };
	}

	/** @throws BadRequestException when no notice can reach the person in the organization. */
	async require(scope: IReminderScope, recipient: IReminderRecipient): Promise<IReminderPerson> {
		const person = await this.find(scope, recipient);
		if (!person) {
			throw new BadRequestException(
				'The person to remind has no active employee record in the organization, so no notice can reach them.'
			);
		}
		return person;
	}

	/**
	 * The employee record the notice of someone's reminder for a colleague names as its sender: the person's own in the
	 * organization, or the one they left behind.
	 */
	async senderOf(scope: IReminderScope, userId: ID): Promise<ID | null> {
		const working = await this.find(scope, { userId });
		if (working) {
			return working.employeeId;
		}
		const former = await this.dataSource.getRepository(Employee).findOne({
			where: { tenantId: scope.tenantId, organizationId: scope.organizationId, userId },
			select: { id: true }
		});
		return former?.id ?? null;
	}
}
