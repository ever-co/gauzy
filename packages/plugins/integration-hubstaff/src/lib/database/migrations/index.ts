import { CreateHubstaffSyncState1791000095310 } from './1791000095310-CreateHubstaffSyncState';
import { SeedHubstaffSyncRunsFeature1791000095320 } from './1791000095320-SeedHubstaffSyncRunsFeature';

/** The plugin's migrations, oldest first (they run in timestamp order with the platform's). */
export const HUBSTAFF_MIGRATIONS = [CreateHubstaffSyncState1791000095310, SeedHubstaffSyncRunsFeature1791000095320];
