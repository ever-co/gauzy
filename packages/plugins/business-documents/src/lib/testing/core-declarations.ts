/**
 * `@gauzy/core` for a spec that reads what the plugin declares and opens no database: the real migration helpers,
 * entity decorators and column transformers, and plain classes for what the plugin extends or names. The barrel itself
 * boots the whole application graph.
 */
export * from '@gauzy/core/src/lib/database/migration-helpers';
export * from '@gauzy/core/src/lib/core/decorators/entity';
export * from '@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe';
export * from '@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe';

export class ActivityLog {}
export class MikroOrmBaseEntityRepository {}
export class RequestContext {}
export class TenantOrganizationBaseEntity {}
