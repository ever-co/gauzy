/**
 * What a plugin declares to the data exchange layer in code.
 *
 * Import profiles, migration toolkits and merge participants are named by a stable key,
 * `<domain>.<name>`, so a saved mapping, a toolkit run and a merge keep naming the same declaration
 * across releases. The platform unions what every loaded plugin declares at boot.
 */

/**
 * An import profile: a composite import target a plugin owns, such as a chart of accounts.
 */
export interface IImportProfileDeclaration {
	/** Stable key, `<domain>.<name>`, for example `accounting.chart`. */
	readonly key: string;
}

/**
 * A migration toolkit: an ordered set of import steps that loads a new organization.
 */
export interface IMigrationToolkitDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;
}

/**
 * A merge participant: a plugin's own table that a merge of two records must repoint.
 */
export interface IMergeParticipantDeclaration {
	/** Stable key, `<domain>.<name>`. */
	readonly key: string;
}
