import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, IsNull, ObjectLiteral, Repository } from 'typeorm';
import { ID, IRecordRef, IRecordType } from '@gauzy/contracts';
import { assertMayEditRecords, declaredRecordType, holdsAnyPermission, RequestContext } from '@gauzy/core';
import { IReminderScope } from './reminder-people';

/** The records reminders are about, read through the platform's record types. */
@Injectable()
export class ReminderRecords {
	constructor(private readonly dataSource: DataSource) {}

	/**
	 * Refuses a caller who may not edit the records of the type, with the permissions its update route asks for.
	 *
	 * @throws ApiException `403` for a role that holds none of them.
	 */
	assertMayEdit(recordType: string): void {
		this.typeOf(recordType);
		assertMayEditRecords(recordType);
	}

	/**
	 * Refuses a record the caller may not see: of a type they may not view, of another organization, or none at all.
	 * Each of them answers as a missing record.
	 */
	async assertVisible(scope: IReminderScope, record: IRecordRef): Promise<void> {
		const { permissions } = this.typeOf(record.recordType);
		const mayView = holdsAnyPermission(RequestContext.currentPermissions(), permissions.view);
		const isThere = mayView && (await this.isInOrganization(scope, record));
		if (!isThere) {
			throw new NotFoundException('The record to remind of was not found.');
		}
	}

	/**
	 * Whether a reminder's record was deleted. A record of a type no loaded package declares, or one declared without an
	 * entity this process loads, cannot be looked up and counts as there: the feature that owns it cancels its reminders.
	 */
	async isGone(tenantId: ID, record: IRecordRef): Promise<boolean> {
		const records = this.repositoryOf(record.recordType);
		if (!records) {
			return false;
		}
		const isThere = await records.exists({ where: { id: record.recordId, tenantId } });
		return !isThere;
	}

	private async isInOrganization(scope: IReminderScope, record: IRecordRef): Promise<boolean> {
		const row = { id: record.recordId, tenantId: scope.tenantId };
		const records = this.repositoryOf(record.recordType);
		if (!records) {
			return false;
		}
		return records.exists({
			where: [
				{ ...row, organizationId: scope.organizationId },
				// Stored without an organization, the record belongs to the whole tenant.
				{ ...row, organizationId: IsNull() }
			]
		});
	}

	/** @throws BadRequestException when no loaded package declares the type. */
	private typeOf(recordType: string): IRecordType {
		const declared = declaredRecordType(recordType);
		if (!declared) {
			throw new BadRequestException('A reminder cannot be about this kind of record.');
		}
		return declared;
	}

	private repositoryOf(recordType: string): Repository<ObjectLiteral> | null {
		const entity = declaredRecordType(recordType)?.entity;
		if (!entity || !this.dataSource.hasMetadata(entity)) {
			return null;
		}
		return this.dataSource.getRepository(entity);
	}
}
