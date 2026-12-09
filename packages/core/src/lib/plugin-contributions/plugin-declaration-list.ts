import { DynamicModule, Logger, OnModuleInit, Type } from '@nestjs/common';
import { getConfig } from '@gauzy/config';

/**
 * Why a registry refused a plugin's declaration.
 */
export type PluginDeclarationRefusal = 'MISSING_KEY' | 'DUPLICATE_KEY' | 'INVALID_VERSION' | 'DUPLICATE_CATALOGUE_SLUG';

/**
 * A declaration a registry holds under its key.
 */
export interface IKeyedPluginDeclaration {
	readonly key: string;
}

/**
 * One declaration as the plugin contributions report lists it.
 */
export interface IPluginDeclarationEntry {
	/** The member and list it was declared in, for example `reports.datasets`. */
	readonly kind: string;
	/** Its key; empty when the declaration states none. */
	readonly key: string;
	/** Class name of the plugin that declared it. */
	readonly plugin: string;
}

/**
 * A declaration a registry refused, with the reason.
 */
export interface IRefusedPluginDeclaration extends IPluginDeclarationEntry {
	readonly reason: PluginDeclarationRefusal;
	/** For a duplicate, the plugin whose declaration holds the key. */
	readonly heldBy?: string;
}

/**
 * What a registry accepted and refused at boot.
 */
export interface IPluginDeclarationReport {
	readonly accepted: IPluginDeclarationEntry[];
	readonly refused: IRefusedPluginDeclaration[];
}

/**
 * Anything that answers its part of the plugin contributions report.
 */
export interface IPluginDeclarationReporter {
	report(): IPluginDeclarationReport;
}

/**
 * A refusal that names the accepted declaration it conflicts with, so the report can name that declaration's plugin.
 */
export interface IPluginDeclarationConflict {
	readonly reason: PluginDeclarationRefusal;
	/** The key of the accepted declaration the refused one conflicts with. */
	readonly conflictsWithKey: string;
}

/**
 * A rule a declaration must pass beyond carrying a key no other declaration holds.
 *
 * @returns The refusal, or `null` when the declaration passes.
 */
export type PluginDeclarationCheck<T> = (
	declaration: T,
	accepted: readonly T[]
) => PluginDeclarationRefusal | IPluginDeclarationConflict | null;

const REFUSAL_EXPLANATIONS: Record<PluginDeclarationRefusal, string> = {
	MISSING_KEY: 'it declares no key',
	DUPLICATE_KEY: 'the key is already declared',
	INVALID_VERSION: 'its version is not a positive whole number',
	DUPLICATE_CATALOGUE_SLUG: 'another definition already opens from the same catalogue report'
};

/**
 * Refuses a shipped declaration whose version is not a positive whole number, because a clone
 * compares its own version with the shipped one to offer a change.
 *
 * @param declaration The declaration to check.
 * @returns `INVALID_VERSION`, or `null` when the version is valid.
 */
export function checkDeclarationVersion(declaration: { readonly version?: number }): PluginDeclarationRefusal | null {
	const version = declaration.version;
	const isPositiveWholeNumber = Number.isInteger(version) && version > 0;

	if (isPositiveWholeNumber) {
		return null;
	}

	return 'INVALID_VERSION';
}

/**
 * One list of a contribution member, unioned across plugins and keyed by declaration key.
 *
 * The first declaration of a key wins, as for the permission, feature and setting registries; a
 * later one is refused and kept in the report with the plugin that holds the key.
 */
export class PluginDeclarationList<T extends IKeyedPluginDeclaration> implements IPluginDeclarationReporter {
	private readonly accepted = new Map<string, { plugin: string; declaration: T }>();
	private readonly refusals: IRefusedPluginDeclaration[] = [];

	/**
	 * @param kind The member and list, for example `reports.datasets`.
	 * @param checks The rules every declaration of the list must pass.
	 */
	constructor(
		private readonly kind: string,
		private readonly checks: ReadonlyArray<PluginDeclarationCheck<T>> = []
	) {}

	/**
	 * Adds what one plugin declares in this list.
	 *
	 * @param plugin Class name of the declaring plugin.
	 * @param declarations The list as declared; anything but an array declares nothing.
	 */
	addAll(plugin: string, declarations: readonly T[] | undefined): void {
		if (!Array.isArray(declarations)) {
			return;
		}

		for (const declaration of declarations) {
			this.add(plugin, declaration);
		}
	}

	/**
	 * @param key A declaration key.
	 * @returns The accepted declaration, or `undefined` when no plugin declares the key.
	 */
	find(key: string): T | undefined {
		return this.accepted.get(key)?.declaration;
	}

	/**
	 * @returns Every accepted declaration, in declaration order.
	 */
	all(): T[] {
		return [...this.accepted.values()].map((entry) => entry.declaration);
	}

	/**
	 * @returns What the list accepted and refused.
	 */
	report(): IPluginDeclarationReport {
		const accepted = [...this.accepted.entries()].map(([key, entry]) => ({
			kind: this.kind,
			key,
			plugin: entry.plugin
		}));

		return { accepted, refused: [...this.refusals] };
	}

	private add(plugin: string, declaration: T): void {
		const key = declaration?.key;
		const hasKey = typeof key === 'string' && key.length > 0;

		if (!hasKey) {
			this.refusals.push({ kind: this.kind, key: '', plugin, reason: 'MISSING_KEY' });
			return;
		}

		// A key another plugin holds is reported before the list's rules run, so the refusal names the
		// plugin it collides with even when the declaration has other defects.
		const holder = this.accepted.get(key);

		if (holder) {
			this.refusals.push({ kind: this.kind, key, plugin, reason: 'DUPLICATE_KEY', heldBy: holder.plugin });
			return;
		}

		const refusal = this.firstRefusal(declaration);

		if (refusal) {
			this.refusals.push(this.refusalEntry(key, plugin, refusal));
			return;
		}

		this.accepted.set(key, { plugin, declaration });
	}

	private refusalEntry(
		key: string,
		plugin: string,
		refusal: PluginDeclarationRefusal | IPluginDeclarationConflict
	): IRefusedPluginDeclaration {
		if (typeof refusal === 'string') {
			return { kind: this.kind, key, plugin, reason: refusal };
		}
		const heldBy = this.accepted.get(refusal.conflictsWithKey)?.plugin;
		return { kind: this.kind, key, plugin, reason: refusal.reason, heldBy };
	}

	private firstRefusal(declaration: T): PluginDeclarationRefusal | IPluginDeclarationConflict | null {
		const accepted = this.all();

		for (const check of this.checks) {
			const refusal = check(declaration, accepted);

			if (refusal) {
				return refusal;
			}
		}

		return null;
	}
}

/**
 * The boot path every registry of a contribution member shares.
 *
 * A subclass names its lists and how a plugin's member fills them; the base reads the configured
 * plugin list once, logs every refusal and the number of accepted declarations, and answers the
 * plugin contributions report.
 */
export abstract class PluginDeclarationRegistry implements OnModuleInit, IPluginDeclarationReporter {
	protected abstract readonly logger: Logger;

	/**
	 * What the boot log line counts, for example `report declaration(s)`.
	 */
	protected abstract readonly noun: string;

	/**
	 * Builds the registry from the configured plugin list.
	 */
	onModuleInit(): void {
		this.register(getConfig().plugins ?? []);
		this.logReport();
	}

	/**
	 * @returns What every list of the member accepted and refused.
	 */
	report(): IPluginDeclarationReport {
		const reports = this.lists().map((list) => list.report());

		return {
			accepted: reports.flatMap((report) => report.accepted),
			refused: reports.flatMap((report) => report.refused)
		};
	}

	/**
	 * Adds what every plugin declares to the registry's lists.
	 *
	 * @param plugins The configured plugin list.
	 */
	protected abstract register(plugins: Array<Type<unknown> | DynamicModule>): void;

	/**
	 * @returns The lists of the member.
	 */
	protected abstract lists(): ReadonlyArray<IPluginDeclarationReporter>;

	private logReport(): void {
		const { accepted, refused } = this.report();

		for (const refusal of refused) {
			this.logger.warn(describeRefusal(refusal));
		}

		if (accepted.length > 0) {
			this.logger.log(`Registered ${accepted.length} plugin ${this.noun}.`);
		}
	}
}

/**
 * @param refusal A refused declaration.
 * @returns The boot log line that names it, its plugin and the reason.
 */
function describeRefusal(refusal: IRefusedPluginDeclaration): string {
	const subject = `Ignoring the ${refusal.kind} declaration "${refusal.key}" of ${refusal.plugin}`;

	const isDuplicateKey = refusal.reason === 'DUPLICATE_KEY';

	if (isDuplicateKey && refusal.heldBy) {
		return `${subject}: ${refusal.heldBy} already declares the key, and the first declaration wins.`;
	}

	if (refusal.heldBy) {
		return `${subject}: ${REFUSAL_EXPLANATIONS[refusal.reason]}, in ${refusal.heldBy}; the first declaration wins.`;
	}

	return `${subject}: ${REFUSAL_EXPLANATIONS[refusal.reason]}.`;
}
