/**
 * The manager of a repository double whose store holds no other table: `assertPlainReferencesNotForeign` and
 * `assertEntityReferenceNotForeign` then have no row to read. What they refuse is asserted on real rows in
 * `plain-reference-writes.db.spec.ts` and `entity-reference-writes.db.spec.ts`.
 */
export const managerWithoutTables = { connection: { hasMetadata: () => false } };
