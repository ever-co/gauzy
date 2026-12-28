import * as chalk from 'chalk';
import { SeederModule, skipExport } from '@gauzy/core';
import { GauzyCorePlugin as Plugin, IOnPluginBootstrap, IOnPluginDestroy, IOnPluginSeedable } from '@gauzy/plugin';
import { DOCS_MIGRATIONS } from './database/docs-migrations';
import { DocsModule } from './docs.module';
import { DOCS_PERMISSION_CONTRIBUTIONS } from './docs.permissions';
import { DOCS_SETTING_CONTRIBUTIONS } from './docs.settings';
import { ALL_DOC_ENTITIES, DocumentChunk, DocumentIndexState } from './entities';
import { DocsCommentAnchorFieldResolver, DocsCommentAnchorResolver } from './graphql/docs-comment-anchor.resolver';
import { docsSchemaExtensions } from './graphql/docs.schema';
import { DocumentImportService } from './import/document-import.service';
import { DocsRecoveryService } from './knowledge/queue/docs-recovery.service';
import { DocsSeederService } from './seeds/docs-seeder.service';
import { DocumentSubscriber } from './subscribers/document.subscriber';
import { DocumentVersionSubscriber } from './subscribers/document-version.subscriber';

/**
 * Keep the knowledge tables OUT of export archives (`02-domain-model.md` §15/§20,
 * `08-permissions-security.md` §10.3/§11).
 *
 * 🛑 They stay in `entities` below — the ORM must still create and map them. What this removes is
 * their automatic registration in the export/import repository graph, where they would ship a full
 * second copy of every document's extracted text (`DocumentChunk`) plus its embeddings
 * (`DocumentIndexState`), outside the per-document access control that governs the originals.
 *
 * After an import the two tables are rebuilt by re-indexing the imported documents — which is
 * required anyway, since embeddings are only valid for the model version that produced them.
 *
 * Applied here rather than as `@SkipExport()` on the entity classes so the marker sits next to the
 * `entities` registration it qualifies; the declarative decorator is equivalent. Module scope is
 * deliberate: `RepositoriesService.createDynamicInstanceForPluginEntities()` reads the marker on
 * `onModuleInit`, long after this file is first evaluated.
 */
skipExport(DocumentChunk, DocumentIndexState);

@Plugin({
	imports: [DocsModule, SeederModule],
	// 🛑 Use ALL_DOC_ENTITIES, never a hand-written list. This array WAS hand-written and drifted:
	// `DocumentInboundAddress` was added to the ORM feature modules but not here, and MikroORM
	// discovers entities from exactly this registration — so the API crash-looped at boot with
	// "Metadata for entity DocumentInboundAddress not found". A hand-maintained duplicate of a list
	// that already exists is a latent outage; there is now only one list.
	entities: [...ALL_DOC_ENTITIES],
	// The grants of the drive permissions for the tenants that exist; the hub's tables are migrated by core.
	migrations: [...DOCS_MIGRATIONS],
	// The drive (`FEATURE_DRIVE`): declared here, read by nothing until its routes arrive.
	permissions: DOCS_PERMISSION_CONTRIBUTIONS,
	settings: DOCS_SETTING_CONTRIBUTIONS,
	// The comment anchors of pages (`Comment.documentAnchor`, `documentCommentAnchors`, set / remove), the REST routes' twins.
	extensions: {
		schema: docsSchemaExtensions,
		resolvers: [DocsCommentAnchorResolver, DocsCommentAnchorFieldResolver]
	},
	subscribers: [DocumentSubscriber, DocumentVersionSubscriber],
	providers: [DocsSeederService]
})
export class DocsPlugin implements IOnPluginBootstrap, IOnPluginDestroy, IOnPluginSeedable {
	// We disable by default additional logging for each event to avoid cluttering the logs
	private readonly logEnabled = true;

	constructor(
		private readonly docsSeederService: DocsSeederService,
		private readonly docsRecoveryService: DocsRecoveryService,
		private readonly documentImportService: DocumentImportService
	) {}

	/**
	 * Called when the plugin is being initialized. Schedules the delayed, non-blocking
	 * `docs-processing` startup recovery scan (§7.5 of the backend spec).
	 * (The AI-chat tool registration hooks in here in a later milestone.)
	 */
	onPluginBootstrap(): void | Promise<void> {
		if (this.logEnabled) {
			console.log(chalk.green(`${DocsPlugin.name} is being bootstrapped...`));
		}
		this.docsRecoveryService.scheduleStartupScan();
		// Imports whose job was lost (a Redis flush, an inline run in a process that stopped) are resumed.
		this.documentImportService.scheduleStartupResume();
	}

	/**
	 * Called when the plugin is being destroyed.
	 */
	onPluginDestroy(): void | Promise<void> {
		this.docsRecoveryService.cancelStartupScan();
		this.documentImportService.cancelStartupResume();
		if (this.logEnabled) {
			console.log(chalk.red(`${DocsPlugin.name} is being destroyed...`));
		}
	}

	/**
	 * Seed basic plugin data — reserved, no-op in v1.
	 */
	async onPluginBasicSeed() {
		await this.docsSeederService.seedBasic();
	}

	/**
	 * Seed default data: the 11 system categories + the starter folder/page per organization.
	 */
	async onPluginDefaultSeed() {
		try {
			await this.docsSeederService.seedDefault();

			if (this.logEnabled) {
				console.log(chalk.green(`Default data seeded successfully for ${DocsPlugin.name}.`));
			}
		} catch (error) {
			console.error(chalk.red('Error seeding default data:', error));
		}
	}

	/**
	 * Seed random (demo) data: demo folders, files, and pages so every filter chip has data.
	 */
	async onPluginRandomSeed() {
		try {
			await this.docsSeederService.seedRandom();

			if (this.logEnabled) {
				console.log(chalk.green(`Random data seeded successfully for ${DocsPlugin.name}.`));
			}
		} catch (error) {
			console.error(chalk.red('Error seeding random data:', error));
		}
	}
}
