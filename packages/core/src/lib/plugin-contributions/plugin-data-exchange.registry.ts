import { DynamicModule, Injectable, Logger, Type } from '@nestjs/common';
import type {
	IImportProfileDeclaration,
	IMergeParticipantDeclaration,
	IMigrationToolkitDeclaration
} from '@gauzy/contracts';
import { getDataExchangeContributionsFromPlugins } from '@gauzy/plugin';
import {
	IPluginDeclarationReporter,
	PluginDeclarationList,
	PluginDeclarationRegistry
} from './plugin-declaration-list';

/**
 * Registry of the import profiles, migration toolkits and merge participants the loaded plugins
 * declare.
 *
 * The registry only unions the declarations; the data exchange plugin is what runs them. Without
 * it loaded the declarations are listed and nothing else reads them.
 */
@Injectable()
export class PluginDataExchangeRegistry extends PluginDeclarationRegistry {
	protected readonly logger = new Logger(PluginDataExchangeRegistry.name);
	protected readonly noun = 'data exchange declaration(s)';

	private readonly profileList = new PluginDeclarationList<IImportProfileDeclaration>('dataExchange.importProfiles');
	private readonly toolkitList = new PluginDeclarationList<IMigrationToolkitDeclaration>(
		'dataExchange.migrationToolkits'
	);
	private readonly participantList = new PluginDeclarationList<IMergeParticipantDeclaration>(
		'dataExchange.mergeParticipants'
	);

	/**
	 * @returns Every declared import profile.
	 */
	importProfiles(): IImportProfileDeclaration[] {
		return this.profileList.all();
	}

	/**
	 * @returns Every declared migration toolkit.
	 */
	migrationToolkits(): IMigrationToolkitDeclaration[] {
		return this.toolkitList.all();
	}

	/**
	 * @returns Every declared merge participant.
	 */
	mergeParticipants(): IMergeParticipantDeclaration[] {
		return this.participantList.all();
	}

	/**
	 * @param key An import profile key.
	 * @returns The profile, or `undefined` when no plugin declares it.
	 */
	importProfile(key: string): IImportProfileDeclaration | undefined {
		return this.profileList.find(key);
	}

	/**
	 * @param key A migration toolkit key.
	 * @returns The toolkit, or `undefined` when no plugin declares it.
	 */
	migrationToolkit(key: string): IMigrationToolkitDeclaration | undefined {
		return this.toolkitList.find(key);
	}

	/**
	 * @param key A merge participant key.
	 * @returns The participant, or `undefined` when no plugin declares it.
	 */
	mergeParticipant(key: string): IMergeParticipantDeclaration | undefined {
		return this.participantList.find(key);
	}

	protected register(plugins: Array<Type<unknown> | DynamicModule>): void {
		for (const { plugin, contribution } of getDataExchangeContributionsFromPlugins(plugins)) {
			this.profileList.addAll(plugin, contribution.importProfiles);
			this.toolkitList.addAll(plugin, contribution.migrationToolkits);
			this.participantList.addAll(plugin, contribution.mergeParticipants);
		}
	}

	protected lists(): ReadonlyArray<IPluginDeclarationReporter> {
		return [this.profileList, this.toolkitList, this.participantList];
	}
}
