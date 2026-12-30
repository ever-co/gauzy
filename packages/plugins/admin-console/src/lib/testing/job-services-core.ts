/**
 * The parts of `@gauzy/core` the console's job services use, for their specs, whose barrel would boot the whole
 * application graph: the kernel's own CRUD base, error catalogue, version increment, ledger and dead-letter rules,
 * bulk result, ORM switch, numeric column transformer, stand-ins for the entity decorators, and the ledger's and the
 * dead-letter store's bounds as their services state them.
 *
 * Used as `jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore())`.
 */
export function jobServicesCore(): Record<string, unknown> {
	const decorator = () => () => undefined;
	class TenantOrganizationBaseEntity {}
	return {
		...jest.requireActual('@gauzy/core/src/lib/core/errors/api-error-codes'),
		...jest.requireActual('@gauzy/core/src/lib/core/errors/api-exception'),
		...jest.requireActual('@gauzy/core/src/lib/job-execution/job-execution.filter'),
		...jest.requireActual('@gauzy/core/src/lib/job-dead-letter/job-dead-letter.filter'),
		...jest.requireActual('@gauzy/core/src/lib/job-dead-letter/job-dead-letter.transition'),
		...jest.requireActual('@gauzy/core/src/lib/api/bulk'),
		...jest.requireActual('@gauzy/core/src/lib/logger/http-request-logger/redact-request-url'),
		CrudService: jest.requireActual('@gauzy/core/src/lib/core/crud/crud.service').CrudService,
		MikroOrmBaseEntityRepository: jest.requireActual(
			'@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'
		).MikroOrmBaseEntityRepository,
		MultiORMEnum: jest.requireActual('@gauzy/core/src/lib/core/utils').MultiORMEnum,
		ColumnNumericTransformerPipe: jest.requireActual(
			'@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'
		).ColumnNumericTransformerPipe,
		bumpVersion: jest.requireActual('@gauzy/core/src/lib/concurrency/version.util').bumpVersion,
		runInMikroOrmContext: jest.requireActual('@gauzy/core/src/lib/core/context/mikro-orm-context')
			.runInMikroOrmContext,
		JobExecutionService: { DEFAULT_PAGE_SIZE: 50, MAX_PAGE_SIZE: 500, STALE_RUN_TTL_MS: 60_000 },
		JobDeadLetterService: { DEFAULT_PAGE_SIZE: 50, MAX_PAGE_SIZE: 500 },
		TenantOrganizationBaseEntity,
		ColumnIndex: decorator,
		JsonColumn: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		SkipExport: decorator,
		VersionedColumn: decorator
	};
}
