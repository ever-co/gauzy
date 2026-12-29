import { MigrationInterface } from 'typeorm';
import { SeedFixedAssetsFeature1791000080190 } from './migrations';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const FIXED_ASSETS_MIGRATIONS: Array<new () => MigrationInterface> = [SeedFixedAssetsFeature1791000080190];
