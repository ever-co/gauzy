/**
 * Public API Surface of @gauzy/core
 */
export { bootstrap, registerPluginConfig } from './lib/bootstrap';
export { GRAPHQL_MAX_BODY_BYTES_ENV, resolveGraphqlBodyLimit } from './lib/bootstrap/body-parsers';
export * from './lib/core';
export {
	ALLOWED_ARCHIVE_EXTENSIONS,
	ALLOWED_ARCHIVE_MIME_TYPES,
	ALLOWED_AUDIO_EXTENSIONS,
	ALLOWED_AUDIO_MIME_TYPES,
	ALLOWED_IMAGE_EXTENSIONS,
	ALLOWED_IMAGE_MIME_TYPES,
	ALLOWED_VIDEO_EXTENSIONS,
	ALLOWED_VIDEO_MIME_TYPES,
	BLOCKED_UPLOAD_EXTENSIONS,
	SCRIPT_CAPABLE_NON_DOCUMENT_EXTENSIONS,
	FileStorage,
	FileStorageFactory,
	MARKUP_SCAN_MAX_BYTES,
	MAX_BUFFERED_FILE_BYTES,
	UploadedFileStorage,
	archiveUploadFileFilter,
	assertNotMarkupContent,
	audioUploadFileFilter,
	createImageThumbnail,
	createUploadFileFilter,
	documentUploadFileFilter,
	FileContentTooLargeError,
	fileContentToBuffer,
	imageUploadFileFilter,
	isMarkupContent,
	readStorageFileAsBuffer,
	StorageFileReadError,
	shouldScanForMarkup,
	thumbnailFileName,
	videoUploadFileFilter,
	RENDERABLE_KEY_EXTENSIONS,
	runWithTenantStorageSettings,
	toSafeStorageExtension
} from './lib/core/file-storage';
export type { ReadStorageFileOptions, StorageFileReadFailure, StoredFileContent } from './lib/core/file-storage';
export { LazyFileInterceptor } from './lib/core/interceptors';
export * from './lib/core/seeds';
export {
	ConnectionEntityManager,
	createMigration,
	generateMigration,
	prepareSQLQuery,
	revertLastDatabaseMigration,
	runDatabaseMigrations,
	showPendingDatabaseMigrations,
	// An app that builds its own TypeORM data source on SQLite needs the same transaction queue the
	// platform's data source gets — see embedded-transaction-queue.ts.
	createPlatformDataSource,
	serializeEmbeddedTransactions,
	hasEmbeddedTransactionQueue,
	EmbeddedTransactionWaitTimeoutError,
	EMBEDDED_TRANSACTION_WAIT_TIMEOUT_MS
} from './lib/database';
// The four things a service needs to write one raw statement that runs on all four dialects: the
// identifier quoting MySQL disagrees about, the timestamp and boolean spellings it also disagrees
// about, the rewrite from named parameters into the placeholders every driver actually binds, and
// the affected-row count whose shape differs in every driver. A plugin that has to restate any of
// them writes its own, and the four copies drift — which is exactly how a conditional UPDATE came
// to zero the column it was supposed to increment.
export {
	booleanLiteral,
	currentTimestampExpression,
	quoteIdentifier,
	readAffectedRows,
	toPositionalStatement
} from './lib/database/database.helper';
export type { IPositionalStatement } from './lib/database/database.helper';
// The learn-more links of the What's New entries seeded for the other Ever products: deployment settings, not code.
export { WHATS_NEW_LINK_SETTINGS, whatsNewLinkUrl } from './lib/database/whats-new-links';
export type { WhatsNewLink } from './lib/database/whats-new-links';
// The probes a migration needs to add a `CHECK` safely: a rule about a populated table is added on its
// own tick, long after the file that created the table, and every package that adds one needs the same
// four probes — the table, the columns the rule reads, the constraint's own absence, and the embedded
// dialect, which cannot add a constraint to an existing table at all.
export {
	addCheckConstraint,
	dropCheckConstraint,
	hasCheckConstraint,
	supportsCheckConstraints
} from './lib/database/check-constraint.helper';
export type {
	ICheckConstraintDefinition,
	TCheckConstraintOutcome
} from './lib/database/check-constraint.helper';
// The probes and idempotent DDL a plugin's hand-written migrations need on all three dialects, the step that gives the
// roles of existing tenants a plugin's default permissions, and the one that adds its features to their catalogue.
export {
	addColumnIfMissing,
	addForeignKeyIfMissing,
	createIndexIfMissing,
	databaseScopedMysqlLockName,
	dropTableIfExists,
	grantDefaultRolePermissions,
	grantRolePermissions,
	hasColumn,
	hasConstraint,
	hasIndex,
	lockMigrations,
	migrationDialect,
	MYSQL_MIGRATION_LOCK_TIMEOUT_SECONDS,
	quoteIdentifierFor,
	readDatabaseScopedMysqlLockName,
	roleGrantsOf,
	seedDefaultOffFeatures,
	sqliteForeignKeys,
	sqliteTenantOrganizationForeignKeys,
	tenantOrganizationBaseColumns,
	tenantOrganizationBaseIndexes,
	tenantOrganizationForeignKeys,
	withDatabaseScopedMysqlLock,
	withMysqlNamedLock
} from './lib/database/migration-helpers';
export type {
	MigrationColumnType,
	MigrationDialect,
	MigrationFeatureRow,
	MigrationForeignKeySpec,
	MigrationIndexSpec,
	RoleGrants
} from './lib/database/migration-helpers';
// The process-wide budget of pooled connections a plugin may hold a database lock on while its locked work runs.
export {
	lockConnectionSlots,
	releaseLockConnectionSlot,
	takeLockConnectionSlot
} from './lib/database/lock-connection-slots';
// Creates a tenant-scoped table with its indexes and foreign keys, for a plugin's migrations as well as core's.
export { createCoreTableIfMissing } from './lib/database/core-table';
export type { ICoreTableSpec } from './lib/database/core-table';
export * from './lib/event-bus';
export * from './lib/logger';
export { EVER_REDIS_CLIENT, RedisModule } from './lib/redis';
export * from './lib/shared';

export { PasswordHashModule, PasswordHashService } from './lib/password-hash';
// `ActivityLogModule` and `MentionModule` are `@Global()`, so a plugin can inject these services
// without importing either module — but it still needs the classes as DI tokens/types. Exporting
// them is what lets a plugin write its own activity-log timeline and @mention fan-out through the
// platform mechanisms instead of re-implementing them.
export { ActivityLogService } from './lib/activity-log/activity-log.service';
export { MentionService } from './lib/mention/mention.service';
// The in-process facts the real-time channel turns into change hints (`@gauzy/plugin-realtime`).
export { CreateMentionEvent } from './lib/mention/events';
// 🛑 `@Global()` means "available everywhere ONCE IMPORTED", not "always present". The API gets
// both modules through core's own `AppModule`; a host that builds its own module graph —
// `apps/worker`, which runs the plugin pipelines without core's HTTP `AppModule` — has to import
// them itself or it fails DI at boot on the first plugin that injects either service.
export { ActivityLogModule } from './lib/activity-log/activity-log.module';
// The task change fact (field values before and after) the task automations plugin fires its rules on
// (`@gauzy/plugin-task-automations`): `@nestjs/cqrs` dispatches on the class, so a plugin handler needs this one.
export { ActivityLogEvent } from './lib/activity-log/events/activity-log.event';
export { MentionModule } from './lib/mention/mention.module';
// Links between two records: a package that makes or lists them imports `ResourceLinkModule`, which is not global, and
// injects `ResourceLinkService`.
export { ResourceLinkModule } from './lib/resource-link/resource-link.module';
export { ResourceLinkService } from './lib/resource-link/resource-link.service';
// The notification facts other packages act on: the Inbox files created notifications as items and mirrors
// their read state; the real-time channel turns them into addressed hints.
export {
	EmployeeCreateNotificationEvent,
	EmployeeNotificationCreatedEvent,
	EmployeeNotificationUpdatedEvent
} from './lib/employee-notification/events';
export type { IEmployeeNotificationStateChange } from './lib/employee-notification/events';
// The categories a package sends notices under, declared at its bootstrap.
export {
	isPlatformNotificationKind,
	notificationCategoryFilingOf,
	registeredNotificationCategories,
	registerNotificationCategories,
	withdrawNotificationCategories
} from './lib/employee-notification/notification-category.registry';
export type { INotificationCategoryFiling } from './lib/employee-notification/notification-category.registry';
// How a package sends a notice: it imports `EmployeeNotificationModule` and injects `NotificationDispatcher`. A plugin
// that sends notices its own way has `NOTIFICATION_DISPATCHER` bound in `apps/api/src/plugin-composition.ts` (a
// binding in the plugin's own module is not seen by the core) and files in-app entries through
// `EmployeeNotificationDispatcher`.
export { EmployeeNotificationModule } from './lib/employee-notification/employee-notification.module';
export {
	EmployeeNotificationDispatcher,
	NOTIFICATION_DISPATCHER,
	NotificationDispatcher
} from './lib/employee-notification/notification-dispatcher';
export { FollowerFanOutService, isNotificationFanOutEnabled } from './lib/entity-subscription/fan-out';
// Same rationale as `MentionService` above, for the entity-subscription fan-out: the handler is
// registered by core, but a plugin that wants an author subscribed to the entity they just created
// (the pattern `CommentService` uses) needs the event CLASS to publish — `@nestjs/cqrs` dispatches
// on the constructor, so a structurally identical local copy would never reach the handler.
export { CreateEntitySubscriptionEvent } from './lib/entity-subscription/events/entity-subscription.create.event';
// `FeatureFlagGuard` is public API (exported from `./lib/shared`), so the module that provides
// its `FeatureService` dependency has to be public too — otherwise any plugin whose controllers
// carry `@UseGuards(..., FeatureFlagGuard)` cannot satisfy it and the whole API fails to
// bootstrap with an `UnknownDependenciesException`.
export { FeatureModule } from './lib/feature/feature.module';
export { FeatureService } from './lib/feature/feature.service';
export { FeatureOrganizationService } from './lib/feature/feature-organization.service';
// The code every `@Resolver` states as `@FeatureFlag(FEATURE_GRAPHQL)`, the plugin resolvers included. It is
// public API so a package reaches it through `@gauzy/core` rather than through a path into this package's
// sources (`@gauzy/core/src/lib/feature/...`), which only the workspace's own layout resolves. The module
// imports `@gauzy/contracts` and nothing else, so exporting it here adds no edge to the kernel's graph.
export { FEATURE_GRAPHQL } from './lib/feature/graphql-feature.code';
// The kernel's `Decimal` scalar, so a package's code-first `@Field()` can name the type its SDL serves instead of
// restating an amount as a `Float` (tools/scripts/money-type-check.mjs). The module imports the decimal kernel and
// graphql-js only.
export { DecimalScalar } from './lib/graphql/scalars/decimal.scalar';
export { RoleAuthorizationService, RoleModule, RoleService } from './lib/role';
// What adds to or narrows the permissions a role grants, user by user (`AUTHORIZATION_STATE_CONTRIBUTORS`): bound by
// the packages that grant permissions beside the role. Unbound, a user holds what their role grants.
export { AUTHORIZATION_STATE_CONTRIBUTORS, provideAuthorizationStateContributors, USER_TYPE_FLAG } from './lib/role';
export type { AuthorizationStateContributors } from './lib/role';
export { RolePermissionModule, RolePermissionService } from './lib/role-permission';
// The approval machinery is public API for the same reason as `FeatureModule` above: a package that
// wants a decision recorded on a document it owns has to file the request against the platform's own
// `request_approval` row rather than declaring a parallel approval table, and it can only do that
// through the module that provides the service and the service itself.
export { RequestApprovalModule } from './lib/request-approval/request-approval.module';
export { RequestApprovalService } from './lib/request-approval/request-approval.service';
// A package that files request approvals of its own type registers what a decision does to its record here.
export { registerRequestApprovalSettler } from './lib/request-approval/request-approval-settler.registry';
export type {
	IRequestApprovalSettlerTransaction,
	RequestApprovalSettler
} from './lib/request-approval/request-approval-settler.registry';
// The finance document is public API for the same reason: a package whose record is billed — an order
// invoiced, an order quoted — issues the platform's own `invoice` row (and, for a quote, the estimate and the
// estimate e-mail that rides it) rather than a parallel accounting table, and it can only do that through the
// module that provides the service and the service itself. The package reaches them from an adapter it binds
// behind a port of its own, so its domain module never imports this one (`apps/api/src/plugin-composition.ts`
// joins the two).
export { InvoiceModule } from './lib/invoice/invoice.module';
export { InvoiceService } from './lib/invoice/invoice.service';
export * from './lib/tenant';
export { UserModule, UserService } from './lib/user';
// The command that invites people through the platform's own invite flow (its e-mail, its role rules, its accept
// path), for a package that invites someone it found elsewhere: the Ever Works integration's "invite to Gauzy".
export { InviteBulkCreateCommand } from './lib/invite/commands/invite.bulk.create.command';
// The invitations, read through their own tenant- and organization-scoped service by a package that shows who
// invited a user: the administration console's sign-in facts of the users page.
export { InviteModule } from './lib/invite/invite.module';
export { InviteService } from './lib/invite/invite.service';
// The reminder and expiry of pending invitations, run in the background by the administration console.
export { InviteLifecycleService } from './lib/invite/invite-lifecycle.service';
export type { IInviteScope } from './lib/invite/invite-lifecycle.service';
// The commands that create an organization and a team through the platform's own paths (their seeding, their
// admin memberships), for a package that creates a workspace a person confirmed elsewhere: the Ever ID sign-in
// plugin's workspace provisioning. `@nestjs/cqrs` dispatches on the constructor, so a copy would reach no handler.
export { OrganizationCreateCommand } from './lib/organization/commands/organization.create.command';
export { OrganizationUpdateCommand } from './lib/organization/commands/organization.update.command';
export { OrganizationTeamCreateCommand } from './lib/organization-team/commands/organization-team.create.command';
// The membership check a REST DTO makes through `@IsOrganizationBelongsToUser()`, for a package that resolves the
// organization from a stored record rather than from the request (an integration ID, for instance).
export { assertCurrentUserBelongsToOrganization } from './lib/user-organization/assert-organization-membership';
// The memberships, added through the path an accepted invitation takes, for a package that adds an existing user of
// the tenant to an organization: the administration console's members route.
export { UserOrganizationModule } from './lib/user-organization/user-organization.module';
export { UserOrganizationService } from './lib/user-organization/user-organization.services';

export * from './lib/organization';
export {
	OrganizationContactCreateCommand,
	OrganizationContactModule,
	OrganizationContactService
} from './lib/organization-contact';
// The comment-access policy contract, for a package whose records carry comments that must follow the record's own
// access rules: it declares a provider with `@CommentParentAccessPolicy()` implementing the interface, and the
// comment API applies it (see `OrganizationContactCommentAccessPolicy`, which governs a contact's notes). The registry
// is exported for a package that hands comment facts to subscribers (the real-time channel) and must apply the same
// read rule at delivery.
export * from './lib/comment/events';
export {
	CommentParentAccessPolicy,
	CommentParentAccessService,
	isSpellingOfRecordType
} from './lib/comment/parent-access';
export type { ICommentParent, ICommentParentAccessPolicy } from './lib/comment/parent-access';
// The poll host contract, for a package whose records carry polls: it declares a provider with
// `@PollHostAccessPolicy()` implementing the interface, and injects `CORE_POLLS` (`PollModule` is `@Global()`).
export { PollModule } from './lib/poll/poll.module';
export { PollService } from './lib/poll/poll.service';
export { PollHostAccessPolicy } from './lib/poll/poll-host-access.policy';
export type { IPollHost, IPollHostAccessPolicy, PollHostAction } from './lib/poll/poll-host-access.policy';
export { PollEvent } from './lib/poll/poll.event';
export type { IPollEventPoll, PollEventType } from './lib/poll/poll.event';
// An organization's custom emoji, for a package whose picker or reactions show them (it imports `ReactionModule`).
export { ReactionModule } from './lib/reaction/reaction.module';
export { CustomEmojiService } from './lib/reaction/custom-emoji/custom-emoji.service';
export {
	OrganizationProjectCreateCommand,
	OrganizationProjectModule,
	OrganizationProjectService,
	OrganizationProjectUpdateCommand
} from './lib/organization-project';
export {
	OrganizationVendorFirstOrCreateCommand,
	OrganizationVendorModule,
	OrganizationVendorService
} from './lib/organization-vendor';

export * from './lib/employee';
export {
	EmployeeAgentProfile,
	EmployeeAgentProfileModule,
	EmployeeAgentProfileService,
	pickAgentProfileInput
} from './lib/employee-agent-profile';
// How the platform reads the days of a time-off request, its weekend and its official holidays, for a plugin that counts
// days as the time-off balances do.
export {
	calendarDayOf,
	calendarSpan,
	DEFAULT_WEEKEND_DAYS,
	holidayDaysWithin,
	knownTimeZone,
	workingDaysByYear,
	yearsOf
} from './lib/time-off-balance/working-days';
export type {
	CalendarBound,
	CalendarDay,
	ICalendarSpan,
	ITimeOffHolidayDates,
	IWorkingDaysOfYear,
	IWorkingDaysOptions
} from './lib/time-off-balance/working-days';
export { AutomationTaskSyncCommand, TaskCreateCommand, TaskModule, TaskService, TaskUpdateCommand } from './lib/tasks';
export { normalizeTaskKey, parseTaskReference, parseTaskReferences, TASK_REFERENCES_MAX } from './lib/tasks/task-reference';
export { TaskLinkClosedEvent } from './lib/tasks/events/task-link-closed.event';

export { IntegrationModule, IntegrationService, integratedUserPassword } from './lib/integration';
export {
	DEFAULT_ENTITY_SETTINGS,
	IntegrationEntitySettingModule,
	IntegrationEntitySettingService
} from './lib/integration-entity-setting';
export {
	IntegrationEntitySettingTiedModule,
	IntegrationEntitySettingTiedService,
	PROJECT_TIED_ENTITIES
} from './lib/integration-entity-setting-tied';
export {
	IntegrationMapModule,
	IntegrationMapService,
	IntegrationMapSyncActivityCommand,
	IntegrationMapSyncEntityCommand,
	IntegrationMapSyncIssueCommand,
	IntegrationMapSyncLabelCommand,
	IntegrationMapSyncOrganizationCommand,
	IntegrationMapSyncProjectCommand,
	IntegrationMapSyncScreenshotCommand,
	IntegrationMapSyncTaskCommand,
	IntegrationMapSyncTimeLogCommand,
	IntegrationMapSyncTimeSlotCommand
} from './lib/integration-map';
export {
	IntegrationSettingCreateCommand,
	IntegrationSettingGetCommand,
	IntegrationSettingGetManyCommand,
	IntegrationSettingModule,
	IntegrationSettingService
} from './lib/integration-setting';
export type {
	IIntegrationSyncCompletion,
	IntegrationManagers,
	SyncedFieldConflict,
	SyncedFieldsMerge,
	SyncedTaskField,
	SyncedTaskFieldsInput,
	SyncedTaskValues
} from './lib/integration-tenant';
export {
	findIntegrationManagers,
	INTEGRATION_MANAGER_PERMISSIONS,
	INTEGRATION_MANAGERS_LIMIT,
	INTEGRATION_TENANT_SYNCED,
	mergeSyncedFields,
	parseSyncedValues,
	sameSyncedValue,
	SYNCED_TASK_COLUMNS,
	SYNCED_TASK_FIELDS,
	syncedValuesOf,
	taskPatchOf,
	withoutKeptFields,
	IntegrationTenantGetCommand,
	IntegrationTenantModule,
	IntegrationTenantService,
	IntegrationTenantSyncService,
	IntegrationTenantUpdateOrCreateCommand
} from './lib/integration-tenant';

export { TenantApiKeyModule, TenantApiKeyService } from './lib/tenant-api-key';

export { CustomTrackingModule, CustomTrackingService } from './lib/time-tracking/custom-tracking';
export { ScreenshotCreateCommand, ScreenshotModule, ScreenshotService } from './lib/time-tracking/screenshot';
export {
	TimeLogCreateCommand,
	TimeLogDeleteCommand,
	TimeLogModule,
	TimeLogService,
	TimeLogUpdateCommand
} from './lib/time-tracking/time-log';
export type { TimeLogDeleteOptions, TimeLogHistoryActor, TimeLogHistoryOptions } from './lib/time-tracking/time-log';
export {
	CreateTimeSlotMinutesCommand,
	TimeSlotCreateCommand,
	TimeSlotModule,
	TimeSlotService
} from './lib/time-tracking/time-slot';
export { TimesheetRecalculateCommand } from './lib/time-tracking/timesheet/commands';
export {
	GetTimerStatusQuery,
	StartTimerCommand,
	StopTimerCommand,
	TimerStartedEvent,
	TimerStatusUpdatedEvent,
	TimerStoppedEvent
} from './lib/time-tracking/timer';
export { CommandHandlers } from './lib/time-tracking/timer/commands/handlers';
export { QueryHandlers } from './lib/time-tracking/timer/queries/handlers';
export { TimerModule } from './lib/time-tracking/timer/timer.module';
export { TimerService } from './lib/time-tracking/timer/timer.service';
// The time-tracking events an outbox consumer subscribes to: the time entry facts, and the timesheet status event.
export {
	TIME_LOG_AGGREGATE_TYPE,
	TIME_LOG_CREATED,
	TIME_LOG_DELETED,
	TIME_LOG_STARTED,
	TIME_LOG_STOPPED,
	TIME_LOG_UPDATED
} from './lib/time-tracking/time-log/time-log-facts.service';
export {
	TIMESHEET_AGGREGATE_TYPE,
	TIMESHEET_STATUS_CHANGED,
	TimesheetStatusTransition
} from './lib/time-tracking/time-tracking-events';
// The event of an organization whose tracking settings changed: it names the settings, never their values.
export {
	ORGANIZATION_AGGREGATE_TYPE,
	ORGANIZATION_TRACKING_SETTINGS_CHANGED
} from './lib/organization/tracking-settings-change';
// The optional ports a feature binds to refuse a time entry, task or timesheet status write before it is written.
export * from './lib/time-tracking/time-tracking.ports';
// The reminders of a timer left running. The worker application fires their schedule, so it imports the schedule's
// module by name (the API consumes it), behind the switch both processes read.
export {
	isTimerRemindersEnabled,
	TimerReminderMaintenanceModule,
	TimerReminderModule,
	TimerReminderScheduleModule,
	TimerReminderService
} from './lib/time-tracking/timer-reminder';
// The reminders of a meeting, on the same terms: the worker application fires their schedule.
export {
	isMeetingRemindersEnabled,
	MeetingReminderMaintenanceModule,
	MeetingReminderModule,
	MeetingReminderScheduleModule,
	MeetingReminderService
} from './lib/employee-appointment/meeting-notifications';
// The reminders of a task's due date to its assignees. The worker application fires their schedule, so it imports the
// schedule's module by name (the API consumes it), behind the switch both processes read.
export {
	isTaskDueRemindersEnabled,
	TaskDueReminderMaintenanceModule,
	TaskDueReminderModule,
	TaskDueReminderScheduleModule,
	TaskDueReminderService
} from './lib/tasks/due-reminder';
// How the core reads the switches of its other code paths, for the administration console, which shows each switch
// read by the same function its code path asks (the reminder and follower switches above are exported already).
export { isTaskTrashEnabled } from './lib/tasks/task-trash-enabled';
export { isTaskViewsEnabled } from './lib/tasks/task-views-enabled';
export { isUserApiTokensEnabled, USER_API_TOKENS_ENV } from './lib/auth/user-api-token/user-api-token.utils';
export { EMBED_TOKENS_ENV, isEmbedEnabled } from './lib/embed/embed.utils';
export { resolveApiCallLogEnabled } from './lib/api-call-log/api-call-log.settings';
// A team's defaults under its members' own notification preferences, which the Inbox delivery reads too.
export {
	teamNotificationDefaultsByEmployee,
	teamNotificationDefaultsOf,
	withTeamNotificationDefaults
} from './lib/employee-notification-setting/team-notification-defaults';
// The payment reminders to the clients of unpaid invoices. The worker application fires their schedule, so it imports
// the schedule's module by name (the API consumes it).
export {
	InvoiceReminderMaintenanceModule,
	InvoiceReminderModule,
	InvoiceReminderScheduleModule,
	InvoiceReminderService
} from './lib/invoice/invoice-reminder';
// The invoices of the clients billed on a schedule. The worker application fires the sweep's schedule, so it imports
// the schedule's module by name (the API consumes it).
export {
	InvoiceScheduleMaintenanceModule,
	InvoiceScheduleRunModule,
	InvoiceScheduleRunService,
	InvoiceScheduleScheduleModule
} from './lib/invoice-schedule';

export * from './lib/database/database.module';
// Export-archive opt-out for plugin entities holding DERIVED data (extracted text, embeddings,
// caches). Public API because the entities that need it live in plugins — without it every plugin
// entity is registered for export automatically, which is right for authored records and wrong for
// tables the platform rebuilds after an import.
export { isExportSkipped, SKIP_EXPORT_METADATA, SkipExport, skipExport } from './lib/export-import/skip-export.decorator';
// Export opt-in for plugin entities whose rows without a tenant are published to every tenant.
export {
	SHARED_ROWS_METADATA,
	shareRowsWithEveryTenant,
	sharesRowsWithEveryTenant
} from './lib/export-import/shared-rows';
// Column-level counterpart: mark a credential column so the CSV export writes it masked. Public for
// the same reason — plugin entities carry credentials too, and `csv-writer` reads properties
// directly, so class-transformer's `@Exclude` does not reach them (GHSA-j5h5-r956-rxc3).
export {
	EXPORT_REDACT_METADATA,
	ExportRedacted,
	exportRedacted,
	getExportRedactedProperties,
	maskEmbeddedSecret,
	redactForExport,
	ExportEntityClass,
	IExportRedactOptions
} from './lib/export-import/export-redact.decorator';
export { ExpenseCreateCommand, ExpenseModule, ExpenseService } from './lib/expense';
export {
	ExpenseCategoriesModule,
	ExpenseCategoriesService,
	ExpenseCategoryFirstOrCreateCommand
} from './lib/expense-categories';
export { IncomeCreateCommand, IncomeModule, IncomeService } from './lib/income';
export { TagTypeModule, TagTypeService } from './lib/tag-type';
export { AutomationLabelSyncCommand, RelationalTagDTO, Taggable, TagModule, TagService } from './lib/tags';
export * from './lib/token';

// Retry safety and optimistic concurrency are conventions a controller adopts with a decorator, and
// the controllers that adopt them live in this package and in plugins alike — a decorator that is
// not part of the public surface cannot be applied from a plugin at all.
export {
	IdempotencyInterceptor,
	// The sweep's module, exported because the process that *ticks* a schedule is not the process
	// that declares it: core's own `AppModule` registers the scheduler root with `enabled: false`, so
	// a maintenance module imported only there contributes its worker and never its cron. The worker
	// application imports this by name for exactly that reason.
	IdempotencyMaintenanceModule,
	IdempotencyModule,
	IdempotencyService,
	Idempotent,
	IDEMPOTENT_METADATA_KEY,
	IDEMPOTENCY_KEY_MEMBER
} from './lib/idempotency';
// The concurrency kernel's surface is the decorator a route adopts *and* the pieces a plugin has to
// name to implement one: the type of the expectation its write is predicated on, the increment that
// keeps every writer moving the counter by the same step, the comparison a write makes when it has a
// child row to write first, and the metadata key a spec reads to assert a route declared the
// convention. A plugin that has to derive or restate any of them from the outside is a plugin that can
// drift from the kernel it is implementing.
//
// `matchesExpectation` and `parseEntityVersion` are on that list because an aggregate whose child rows
// are written before the parent's conditional write has to ask the question *before* it writes them —
// otherwise a caller whose version no longer holds is refused after its change has landed. Asking it
// with a second, hand-written comparison is how the two answers drift apart.
//
// `IVersionedWriter` is on it because a caller that runs a versioned write inside a transaction it opened
// hands the kernel a writer bound to that transaction rather than its service (ADR-26, handover §7.65 item 22).
export {
	Versioned,
	VersionGuard,
	VersionInterceptor,
	VersionedColumn,
	commitVersionedUpdate,
	IVersionedWriter,
	parseIfMatch,
	formatEntityTag,
	versionExpectationOf,
	bumpVersion,
	matchesExpectation,
	parseEntityVersion,
	IVersionExpectation,
	VERSIONED_METADATA_KEY,
	VERSION_EXPECTATION_PROPERTY
} from './lib/concurrency';
/**
 * The API conventions a resource adopts: the query protocol, field-level visibility, bulk
 * application and the accepted-operation handle.
 *
 * Exported because a plugin package has to be able to implement the same conventions as a resource
 * built into core. Without this a plugin can expose a list endpoint but cannot declare what may be
 * filtered, sorted or selected on it, cannot withhold a field from a caller who may not read it, and
 * cannot accept a long-running request — so it would either invent its own or go without.
 */
export * from './lib/api';
/**
 * The record type registry: the one list of the kinds of record that fields, views, comments and links hang on.
 * Exported because a plugin registers its own types there (`registerRecordTypes`) and a package that serves tenant
 * types binds `RECORD_TYPE_SOURCE`.
 */
export * from './lib/record-type';
/**
 * The registries packages declare their document file kinds and "create from this file" actions in. In core, not in the
 * documents plugin, so an editor app or a domain declares its own whether or not that plugin is loaded.
 */
export * from './lib/document-registry';
/**
 * The kernel capabilities every domain builds on: exact money arithmetic, the generic rule engine,
 * the money-adjustment and tax ledgers, document numbering, the retry-safe request store, the
 * transactional outbox, the durable-operation runtime, outbound delivery, and platform search.
 *
 * Exported for the same reason as the API conventions above — a plugin package has to be able to
 * build on the same kernel a resource in core does. A domain that cannot reach the money layer
 * writes its own arithmetic, and a domain that cannot reach the rule engine writes its own
 * conditions; both are how a platform ends up with three of everything.
 */
export * from './lib/money';
export * from './lib/measurement';
export * from './lib/channel';
export * from './lib/channel-domain';
export * from './lib/channel-region';
export * from './lib/region';
export * from './lib/region-country';
export * from './lib/address';
export * from './lib/contact-group';
export * from './lib/contact-group-member';
export * from './lib/contact-credential';
export * from './lib/contact-buyer';
export * from './lib/payment-account-holder';
export * from './lib/payment-method-token';
export * from './lib/payment-instrument';
export * from './lib/rule';
export * from './lib/adjustment';
export * from './lib/tax-line';
export * from './lib/sequence';
export * from './lib/recurrence';
export * from './lib/search';
/**
 * The knowledge-embedding seam lifted from the documents plugin, which still re-exports it from its old paths, so a
 * second consumer embeds through the same pipeline instead of binding to that plugin.
 */
export * from './lib/knowledge-embedding';
export * from './lib/event-outbox';
/**
 * The subscription surface a package streams its events through.
 *
 * A package's subscription field returns {@link tenantScopedEventStream} (its in-process events) or
 * {@link tenantScopedTopicStream} (the tenant topics the outbox consumer and the bus bridge publish to),
 * so the subscriber's tenant is enforced by the kernel rather than restated — or forgotten — by each
 * package; `declareStreamedEvents` is how a package that appends to the outbox makes those facts
 * selectable by `Subscription.events`. Only the plugin-facing members are named: the transport, the hub
 * and the delivery stay the kernel's own.
 */
export {
	currentSubscriberScope,
	currentSubscriberUserId,
	declareStreamedEvents,
	deliverPayloadAsIs,
	observableToAsyncIterable,
	tenantScopedEventStream,
	tenantScopedTopicStream
} from './lib/graphql/subscriptions/plugin-subscription';
export type { SubscriberScope, TenantEventStreamOptions } from './lib/graphql/subscriptions/plugin-subscription';
export { GraphqlSubscriptionModule } from './lib/graphql/subscriptions/graphql-subscription.module';
export { GraphqlPubSub } from './lib/graphql/subscriptions/graphql-pubsub.service';
export {
	NON_SUBSCRIBABLE_EVENT_NAMES,
	SubscriptionCatalogue,
	isEventNameShaped,
	matchesEventSelection
} from './lib/graphql/subscriptions/subscription-catalogue';
export type {
	SubscriptionAudienceCheck,
	SubscriptionAudienceEvent,
	SubscriptionAudienceSubscriber
} from './lib/graphql/subscriptions/subscription-catalogue';
export { GraphqlSubscriptionConsumer } from './lib/graphql/subscriptions/subscription-consumer';
export { GraphqlSubscriptionBusBridge } from './lib/graphql/subscriptions/subscription-bus-bridge';
export type { SubscriptionEnvelope } from './lib/graphql/subscriptions/subscription-hub.service';
export * from './lib/operation';
export * from './lib/offline-sync';
export * from './lib/webhook';
export * from './lib/job-execution';
export * from './lib/job-dead-letter';
export * from './lib/auth/purpose-token';
// The front ends a link may lead to, for a package that sends a person back to one: the payment plugin's checkout,
// whose provider returns the client to the invoice's public page.
export { allowedEmailLinkOrigins, isAllowedEmailLink } from './lib/auth/email-link-origin';
export {
	getPlaceholderImageUrl,
	isDummyImageUrl,
	replaceDummyImageUrl,
	withoutDummyImageHost
} from './lib/placeholder-image/placeholder-image-url';
// The authentication module and service as DI tokens, for sign-in plugins that hand a verified
// identity to Gauzy's own e-mail code, register path and social sign-in instead of re-implementing
// them (the Keycloak and Ever ID sign-in plugins), and the terms acceptance module and service, so a
// plugin's sign-up requires exactly the documents the register form requires.
export { AuthModule } from './lib/auth/auth.module';
export { AuthService } from './lib/auth/auth.service';
// For a plugin's route that lets a holder keep access once a token is gone (linking a sign-in identity, for one).
export { assertFirstPartyRequest } from './lib/auth/oauth-app-first-party';
// Whether the owner of an account's address confirmed it: `emailVerifiedAt` alone also stands on an account opened by an
// invitation, or whose password somebody else set.
export { awaitingOwnerToken, holdsProvenAddress } from './lib/auth/proven-address';
export { accountsOfAddress, isSameAddress } from './lib/auth/same-address';
// The operator's registration switches as the API applies them (APP_USER_REGISTRATION,
// ALLOW_TENANTS_REGISTRATION, ADMIN_PASSWORD_RESET), for a plugin that creates accounts or tenants of its own:
// it asks the same policy, so it can never stay open on a server whose operator closed registration.
export {
	RegistrationPolicyService,
	SelfRegistrationGuard,
	SELF_REGISTRATION_DISABLED_MESSAGE,
	TENANT_REGISTRATION_DISABLED_MESSAGE,
	canResetPasswordByEmail
} from './lib/auth/auth-switches';
// The per-account login failure counter, for the MCP OAuth server (apps/mcp-auth), which checks Gauzy
// passwords against the same database and must give a guesser no more attempts than the API's login does.
export { LoginAttemptModule } from './lib/auth/login-attempt.module';
export { LoginAttemptService, LoginAttemptScope } from './lib/auth/login-attempt.service';
export type { LoginAttempt, LoginAttemptRequest } from './lib/auth/login-attempt.service';
export { TermsAcceptanceModule } from './lib/terms-acceptance/terms-acceptance.module';
export { TermsAcceptanceService } from './lib/terms-acceptance/terms-acceptance.service';
// The instance-wide counters of `GET /api/stats/global`, for the anonymous usage statistics plugin,
// which reads the same counters outside any request (instance-wide, never per tenant).
export { StatsModule } from './lib/stats/stats.module';
export { StatsService } from './lib/stats/stats.service';
// The usage meter behind `USAGE_METER`: plugins inject the token, a process with its own module graph imports
// the module.
export { UsageMeterModule } from './lib/stats/usage-meter.module';
export { UsageMeterService } from './lib/stats/usage-meter.service';
// The email transport seam (plan 04 §5.5, G-P4-5): a provider plugin (Resend, Postmark, ...) registers a resolver
// that supplies an API transport per tenant / organization, and the Inbox sends its replies and forwards through
// `EmailSendService.sendMessage`. With no resolver registered every send takes the SMTP chain as before. Exported at
// the end: `./lib/core` above has loaded the module graph by then, so this adds no edge to it.
export { EmailSendModule } from './lib/email-send/email-send.module';
export { EmailSendService } from './lib/email-send/email-send.service';
export type {
	IOutboundEmailMessage,
	IOutboundEmailResult,
	IOutboundEmailScope,
	OutboundEmailAddress
} from './lib/email-send/email-send.service';
// The sender of a default template a plugin's feature sends (the order confirmation), and the seeding of that template
// on an installation set up before it existed, from the plugin's own migration.
export { EmailService } from './lib/email-send/email.service';
export type { IOrderConfirmationEmail, IOrderConfirmationEmailLine } from './lib/email-send/email.service';
export { EmailTemplateUtils } from './lib/email-template/utils';
export { EmailTransportRegistry, getEmailTransportRegistry } from './lib/email-send/email-transport.registry';
export type {
	IEmailTransportRequest,
	IEmailTransportResolution,
	IEmailTransportResolver
} from './lib/email-send/email-transport.registry';
export { describeEmailSendError, redactEmailAddresses } from './lib/email-send/email-send-error';
// The automatic retry of failed emails. The worker application fires its schedule, so it imports the schedule's module
// by name (the API consumes it).
export {
	EmailRetryMaintenanceModule,
	EmailRetryModule,
	EmailRetryScheduleModule
} from './lib/email-send/email-retry.module';
export { EmailRetryInlineModule } from './lib/email-send/email-retry-inline';
export { EmailRetryService } from './lib/email-send/email-retry.service';
export type { IEmailRetrySweepReport } from './lib/email-send/email-retry.service';
export { isEmailRetryEnabled } from './lib/email-send/email-retry.policy';
// The task templates shared by project templates and by employee onboarding and separation. The module declares no
// route; the features that own a kind of template expose their own.
export * from './lib/task-template';

// The shared defence of public forms, for the plugins whose public routes take submissions from visitors who are
// not signed in (`PUBLIC_FORM_DEFENCE`). Nothing uses it unless a route asks it to.
export * from './lib/public-form-defence';

// The policy of the public links of shared entities (`SHARED_ENTITY_LINK_POLICY`), bound by the access feature: a
// hash beside the token of the links created while it is on, and the code check of the links that ask for one.
// Unbound, links are created and opened as before.
export { SHARED_ENTITY_LINK_POLICY, SHARED_ENTITY_TOKEN_PREFIX } from './lib/shared-entity/shared-entity.links';
export type {
	ISharedEntityLinkPolicy,
	ISharedEntityLinkScope,
	ISharedEntityLinkVisit
} from './lib/shared-entity/shared-entity.links';

// The contracts of personal data and retention: a package declares the kinds of records and logs it keeps for a time
// (`RETENTION_SOURCES`) and how to find, export and erase what it holds of a person (`PERSONAL_DATA_HANDLERS`,
// `registerPersonalDataHandlers`). Declaring either touches no record.
export * from './lib/privacy';
