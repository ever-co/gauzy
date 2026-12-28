import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring, empty until its first service. A controller or resolver added here carries
 * `FeatureFlagGuard` with `@FeatureFlag(FEATURE_AI_AGENTS)`, so that a tenant with the feature off is answered 404 on
 * each of them while the assistant's own routes answer as they always have.
 */
@Module({})
export class AiAgentsModule {}
