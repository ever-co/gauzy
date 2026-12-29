/**
 * Stands in for `@gauzy/ui-core/core` in the specs of this plugin (`jest.mock`): its barrel boots the app's whole
 * service graph, and these suites need only the classes as injection tokens.
 */
export class Store {}
export class ToastrService {}
export class PermissionsGuard {}
export class CurrencyService {}
export class OrganizationVendorsService {}
export class ProductService {}
export class ProductVariantService {}
export class WarehouseService {}
