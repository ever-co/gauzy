import {
	Body,
	Controller,
	Get,
	HttpStatus,
	Query,
	UseGuards,
	Delete,
	HttpCode,
	Param,
	Post,
	Put,
	UsePipes
} from '@nestjs/common';
import { DeepPartial, FindOptionsWhere } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IContact, IPagination, ID, PermissionsEnum } from '@gauzy/contracts';
import { BaseQueryDTO, CrudController } from './../core/crud';
import { ParseJsonPipe, AbstractValidationPipe, UUIDValidationPipe } from './../shared/pipes';
import { TenantPermissionGuard, PermissionGuard } from './../shared/guards';
import { Contact } from './contact.entity';

import { ContactService } from './contact.service';
import { CONTACT_READ_PERMISSIONS } from './contact-read-access';
import { Permissions } from '../shared/decorators';
import { withoutContactCrmFields } from '../shared/crm-fields';
import { TenantOrganizationBaseDTO } from '../core/dto';
@ApiTags('Contact')
@UseGuards(TenantPermissionGuard)
@Controller('/contact')
export class ContactController extends CrudController<Contact> {
	constructor(private readonly contactService: ContactService) {
		super(contactService);
	}

	/**
	 * How many contacts the caller may read.
	 *
	 * The four reads override the inherited routes to attach a permission, which the base declares none of. A contact
	 * is the address of an employee, a candidate or a client, so `ContactService` then keeps each caller to the
	 * contacts of the records they may read, and to their own. The GraphQL fields that mirror them do the same.
	 *
	 * @param options The conditions of the count.
	 * @returns The count.
	 */
	@ApiOperation({ summary: 'Count the contacts the caller may read' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Count retrieved successfully' })
	@UseGuards(PermissionGuard)
	@Permissions(...CONTACT_READ_PERMISSIONS)
	@Get('count')
	override async getCount(@Query() options?: FindOptionsWhere<Contact>): Promise<number> {
		return await this.contactService.countBy(options);
	}

	/**
	 * A page of the contacts the caller may read.
	 *
	 * @param filter The page and its conditions.
	 * @returns The page, and how many contacts match.
	 */
	@ApiOperation({ summary: 'Get a page of the contacts the caller may read' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Records retrieved successfully' })
	@UseGuards(PermissionGuard)
	@Permissions(...CONTACT_READ_PERMISSIONS)
	@Get('pagination')
	override async pagination(@Query() filter?: BaseQueryDTO<Contact>): Promise<IPagination<Contact> | undefined> {
		return await super.pagination(filter);
	}

	@ApiOperation({
		summary: 'Find all contacts.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found contact',
		type: Contact
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(PermissionGuard)
	@Permissions(...CONTACT_READ_PERMISSIONS)
	@Get()
	async findAll(@Query('data', ParseJsonPipe) data: any): Promise<IPagination<IContact>> {
		const { relations, findInput } = data;
		return this.contactService.findAll({ where: findInput, relations });
	}

	/**
	 * One contact, when the caller may read it.
	 *
	 * @param id The contact to read.
	 * @returns The contact.
	 */
	@ApiOperation({ summary: 'Find a contact by ID' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Record found', type: Contact })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@UseGuards(PermissionGuard)
	@Permissions(...CONTACT_READ_PERMISSIONS)
	@Get(':id')
	override async findById(@Param('id', UUIDValidationPipe) id: ID): Promise<Contact> {
		return await this.contactService.findReadableById(id);
	}

	/**
	 * Creates a contact.
	 *
	 * Overrides the inherited `CrudController.create()` route only to attach a permission. The base declares the
	 * route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member of
	 * the tenant could write a contact row, the address and phone record employees, candidates and customers
	 * point at. It now states `ORG_CONTACT_EDIT`, the grant the soft delete and recovery of a contact state
	 * (GHSA-v79w-54p2-wmh5). The GraphQL field that mirrors it states the same.
	 *
	 * @param entity The contact to create.
	 * @param options The inherited options, forwarded to the base route.
	 * @returns The created contact.
	 */
	@ApiOperation({ summary: 'Create new record' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Record created successfully' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid input provided' })
	@HttpCode(HttpStatus.CREATED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CONTACT_EDIT)
	@Post()
	async create(@Body() entity: DeepPartial<Contact>, ...options: any[]): Promise<Contact> {
		return await super.create(withoutContactCrmFields(entity), ...options);
	}

	/**
	 * Updates a contact.
	 *
	 * Overrides the inherited `CrudController.update()` route only to attach a permission, for the reason `create`
	 * gives: `ORG_CONTACT_EDIT` (GHSA-v79w-54p2-wmh5). The base route still strips the members a body never writes.
	 *
	 * @param id The contact to update.
	 * @param entity The columns to change.
	 * @param options The inherited options, forwarded to the base route.
	 * @returns The store's update result, as the base route answers it.
	 */
	@ApiOperation({ summary: 'Update existing record' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Record updated successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid input provided for update' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CONTACT_EDIT)
	@Put(':id')
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: QueryDeepPartialEntity<Contact>,
		...options: any[]
	): Promise<any> {
		return await super.update(id, withoutContactCrmFields(entity), ...options);
	}

	/**
	 * Deletes a contact.
	 *
	 * Overrides the inherited `CrudController.delete()` route only to attach a permission, for the reason `create`
	 * gives: `ORG_CONTACT_EDIT` (GHSA-v79w-54p2-wmh5).
	 *
	 * @param id The contact to delete.
	 * @param options The inherited options, forwarded to the base route.
	 * @returns The store's delete result, as the base route answers it.
	 */
	@ApiOperation({ summary: 'Delete record' })
	@ApiResponse({ status: HttpStatus.NO_CONTENT, description: 'Record deleted successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CONTACT_EDIT)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await super.delete(id, ...options);
	}

	/**
	 * Soft deletes a record by id.
	 *
	 * Overrides the inherited `CrudController.softRemove()` route only to attach a permission. The base declares
	 * the route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member
	 * of the tenant could retire the row. It now states `ORG_CONTACT_EDIT`: the contacts edit grant
	 * (GHSA-v79w-54p2-wmh5). The GraphQL field that mirrors it states the same.
	 *
	 * @param id The record to soft delete.
	 * @param options The inherited options, forwarded to the service.
	 * @returns The soft-deleted record.
	 */
	@ApiOperation({ summary: 'Soft delete a record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record soft deleted successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CONTACT_EDIT)
	@Delete(':id/soft')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<Contact> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a record by id.
	 *
	 * Overrides the inherited `CrudController.softRecover()` route only to attach a permission. The base declares
	 * the route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member
	 * of the tenant could restore the row. It now states `ORG_CONTACT_EDIT`: the contacts edit grant
	 * (GHSA-v79w-54p2-wmh5). The GraphQL field that mirrors it states the same.
	 *
	 * @param id The record to restore.
	 * @param options The inherited options, forwarded to the service.
	 * @returns The restored record.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record restored successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found or not in a soft-deleted state' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CONTACT_EDIT)
	@Put(':id/recover')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<Contact> {
		return await super.softRecover(id, ...options);
	}
}
