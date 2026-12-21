import { SetMetadata } from '@nestjs/common';

/**
 * Metadata key read by `TenantBaseGuard` to find the route whose body names the tenant to move to.
 */
export const TARGET_TENANT_IN_BODY_METADATA = 'targetTenantInBody';

/**
 * Marks a route whose body names the tenant the caller asks to switch to, so `TenantBaseGuard` does not
 * read that tenant as a statement about the caller's own. The header, the query string and the route
 * parameters are still compared with the caller's tenant, and the route's handler must check that the
 * caller may reach the tenant it was given.
 */
export const TargetTenantInBody = (): MethodDecorator => SetMetadata(TARGET_TENANT_IN_BODY_METADATA, true);
