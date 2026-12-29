import { CanActivateFn } from '@angular/router';
import { SUBSCRIPTION_FEATURE, SUBSCRIPTIONS_FALLBACK_LINK } from '../subscription-ui.constants';
import { featureGuard } from './feature-guard';

/** Opens the subscriptions desk only where `FEATURE_SUBSCRIPTION` is on; a link kept from before leads to the home. */
export const subscriptionFeatureGuard: CanActivateFn = featureGuard(SUBSCRIPTION_FEATURE, SUBSCRIPTIONS_FALLBACK_LINK);
