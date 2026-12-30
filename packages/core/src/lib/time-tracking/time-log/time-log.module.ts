import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CqrsModule } from '@nestjs/cqrs';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { BulkExecutor } from '../../api/bulk-executor.service';
import { FieldVisibility } from '../../api/field-visibility.service';
import { OrganizationPermissionGuard } from '../../shared/guards/organization-permission.guard';
import { RolePermissionModule } from '../../role-permission/role-permission.module';
import { EmployeeModule } from './../../employee/employee.module';
import { OrganizationProjectModule } from './../../organization-project/organization-project.module';
import { OrganizationContactModule } from './../../organization-contact/organization-contact.module';
import { CommandHandlers } from './commands/handlers';
import { Organization } from './../../organization/organization.entity';
import { TypeOrmOrganizationRepository } from './../../organization/repository/type-orm-organization.repository';
import { MikroOrmOrganizationRepository } from './../../organization/repository/mikro-orm-organization.repository';
import { TimeLog } from './time-log.entity';
import { TimeLogController } from './time-log.controller';
import { TimeLogService } from './time-log.service';
import { TimeLogHistoryService } from './time-log-history.service';
import { TimeLogProjectMismatchService } from './time-log-project-mismatch.service';
import { ProjectBudgetLimitFieldResolver, TimeLogResolver } from './time-log.resolver';
import { TimeSlotModule } from './../time-slot/time-slot.module';
import { TypeOrmTimeLogRepository } from './repository/type-orm-time-log.repository';
import { MikroOrmTimeLogRepository } from './repository/mikro-orm-time-log.repository';
import { EventOutboxModule } from '../../event-outbox/event-outbox.module';
import { GraphqlSubscriptionModule } from '../../graphql/subscriptions/graphql-subscription.module';
import { TimeLogFactsService } from './time-log-facts.service';

@Module({
	controllers: [TimeLogController],
	imports: [
		// `Organization` is registered here so that `OrganizationPermissionGuard`, which this
		// controller applies, can read the organization time-tracking policy columns.
		TypeOrmModule.forFeature([TimeLog, Organization]),
		MikroOrmModule.forFeature([TimeLog, Organization]),
		RolePermissionModule,
		forwardRef(() => EmployeeModule),
		forwardRef(() => OrganizationProjectModule),
		forwardRef(() => OrganizationContactModule),
		forwardRef(() => TimeSlotModule),
		CqrsModule,
		// The time entry facts (`time_log.*`) the signed webhooks deliver: the outbox they are appended to, and the
		// subscription catalogue that declares their names (TimeLogFactsService).
		EventOutboxModule,
		GraphqlSubscriptionModule
	],
	providers: [
		TimeLogService,
		TimeLogHistoryService,
		TimeLogProjectMismatchService,
		// The GraphQL view of the same resource: declared here because a resolver can only inject
		// services its own module can reach, and this module is what reaches them — the service every
		// field calls, and the command bus the conflict read and the three writes dispatch through.
		TimeLogResolver,
		// The member of the project budget report that is read off the line rather than answered with it.
		ProjectBudgetLimitFieldResolver,
		// Both surfaces apply a batch of manual time with the platform's executor, which authorises it
		// through the platform's field visibility. The organization-policy guard is also a provider, because
		// the batch route asks it about every item as the single route asks it about its body.
		BulkExecutor,
		FieldVisibility,
		OrganizationPermissionGuard,
		TypeOrmTimeLogRepository,
		MikroOrmTimeLogRepository,
		TypeOrmOrganizationRepository,
		MikroOrmOrganizationRepository,
		TimeLogFactsService,
		...CommandHandlers
	],
	exports: [TimeLogService, TypeOrmTimeLogRepository, MikroOrmTimeLogRepository, BulkExecutor]
})
export class TimeLogModule {}
