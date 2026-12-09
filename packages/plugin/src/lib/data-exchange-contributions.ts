import type {
	IImportProfileDeclaration,
	IMergeParticipantDeclaration,
	IMigrationToolkitDeclaration
} from '@gauzy/contracts';

/**
 * Typed builders of a plugin's `dataExchange` contribution member.
 *
 * A plugin writes `dataExchange: { importProfiles: registerImportProfiles([...]) }` on its
 * `@GauzyCorePlugin`. The platform reads the lists at boot, refuses an entry whose key another entry
 * already holds and lists every entry, accepted or refused, in the plugin contributions report.
 */

/**
 * @param profiles The import profiles the plugin ships.
 * @returns The `importProfiles` list of the plugin's `dataExchange` member.
 */
export function registerImportProfiles(profiles: IImportProfileDeclaration[]): IImportProfileDeclaration[] {
	return [...profiles];
}

/**
 * @param toolkits The migration toolkits the plugin ships.
 * @returns The `migrationToolkits` list of the plugin's `dataExchange` member.
 */
export function registerMigrationToolkits(toolkits: IMigrationToolkitDeclaration[]): IMigrationToolkitDeclaration[] {
	return [...toolkits];
}

/**
 * @param participants The merge participants that repoint the plugin's own tables.
 * @returns The `mergeParticipants` list of the plugin's `dataExchange` member.
 */
export function registerMergeParticipants(
	participants: IMergeParticipantDeclaration[]
): IMergeParticipantDeclaration[] {
	return [...participants];
}
