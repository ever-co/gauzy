import { MigrationInterface } from 'typeorm';
import { CreateBusinessDocumentIndexTables1791000070100 } from './migrations/1791000070100-CreateBusinessDocumentIndexTables';
import { CreateBusinessDocumentNumberingTables1791000070110 } from './migrations/1791000070110-CreateBusinessDocumentNumberingTables';
import { CreateBusinessDocumentControlTables1791000070120 } from './migrations/1791000070120-CreateBusinessDocumentControlTables';
import { CreateBusinessDocumentAutomationTables1791000070130 } from './migrations/1791000070130-CreateBusinessDocumentAutomationTables';
import { SeedBusinessDocumentsFeature1791000070190 } from './migrations/1791000070190-SeedBusinessDocumentsFeature';
import { SeedBusinessDocumentsRolePermissions1791000070195 } from './migrations/1791000070195-SeedBusinessDocumentsRolePermissions';

/**
 * The plugin's migrations, oldest first (ordered with the platform's by their timestamps). A migration opens
 * through `business-documents-migration-start.ts`, never through this file, so a migration never imports the set
 * that lists it.
 */
export const BUSINESS_DOCUMENTS_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreateBusinessDocumentIndexTables1791000070100,
	CreateBusinessDocumentNumberingTables1791000070110,
	CreateBusinessDocumentControlTables1791000070120,
	CreateBusinessDocumentAutomationTables1791000070130,
	SeedBusinessDocumentsFeature1791000070190,
	SeedBusinessDocumentsRolePermissions1791000070195
];
