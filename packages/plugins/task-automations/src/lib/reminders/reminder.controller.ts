import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	HttpStatus,
	Param,
	Patch,
	Post,
	Query,
	UnauthorizedException,
	UseGuards
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { ID, IPagination, IReminder } from '@gauzy/contracts';
import {
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { TaskAutomationOrganizationDTO } from '../dto/task-automation.dto';
import { TaskAutomationRuleService } from '../services/task-automation-rule.service';
import { AutomationsFeatures } from '../task-automations.features';
import { ReminderCreateDTO, ReminderListQueryDTO, ReminderUpdateDTO } from './dto/reminder.dto';
import { REMINDER_ROUTE_PREFIX } from './reminder.constants';
import { IReminderCaller, ReminderService } from './reminder.service';

/**
 * `/api/reminders`: the caller's own reminders, those they receive and those they set. The automation engine registers
 * it, and it answers `404` while `FEATURE_AUTOMATIONS` is off for the tenant; the reminders other features schedule
 * are sent either way.
 *
 * No permission is asked for: everyone sees and changes their own reminders only, and one for a colleague needs a
 * record the caller may edit, which the service checks. Answers are `Cache-Control: no-store`.
 */
@ApiTags('Reminders')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(AutomationsFeatures.AUTOMATIONS)
@Permissions()
@Controller(REMINDER_ROUTE_PREFIX)
export class ReminderController {
	constructor(
		private readonly rules: TaskAutomationRuleService,
		private readonly reminders: ReminderService
	) {}

	@Get()
	@UseValidationPipe({ transform: true, whitelist: true })
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'My reminders, of every source, soonest first; those I set for others included.' })
	async list(@Query() query: ReminderListQueryDTO): Promise<IPagination<IReminder>> {
		const { organizationId, ...filter } = query;
		return this.reminders.list(await this.callerOf(organizationId), filter);
	}

	@Get('/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'One of my reminders.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No reminder of mine has that id.' })
	async get(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: TaskAutomationOrganizationDTO
	): Promise<IReminder> {
		return this.reminders.get(await this.callerOf(query.organizationId), id);
	}

	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Set a reminder for me, or for a colleague about a record I may edit.' })
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'For a colleague, about a record I may not edit.' })
	async create(@Body() body: ReminderCreateDTO): Promise<IReminder> {
		const { organizationId, ...input } = body;
		return this.reminders.create(await this.callerOf(organizationId), input);
	}

	@Patch('/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Snooze a reminder of mine to another time, or change the text of one I set.' })
	@ApiResponse({
		status: HttpStatus.CONFLICT,
		description: 'The reminder was cancelled, or set again since it was read.'
	})
	async change(@Param('id', UUIDValidationPipe) id: ID, @Body() body: ReminderUpdateDTO): Promise<IReminder> {
		const { organizationId, ...input } = body;
		return this.reminders.change(await this.callerOf(organizationId), id, input);
	}

	@Delete('/:id')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Dismiss a reminder of mine, or withdraw one I set for a colleague. The row is kept.' })
	async dismiss(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: TaskAutomationOrganizationDTO
	): Promise<IReminder> {
		return this.reminders.dismiss(await this.callerOf(query.organizationId), id);
	}

	/** The caller, in the organization the request works in. */
	private async callerOf(organizationId: ID | undefined): Promise<IReminderCaller> {
		const { userId, ...scope } = await this.rules.callerScope(organizationId);
		if (!userId) {
			throw new UnauthorizedException();
		}
		return { ...scope, userId };
	}
}
