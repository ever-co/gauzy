import { CanActivateFn } from '@angular/router';
import { SUBSCRIPTION_BILLING_FEATURE, SUBSCRIPTIONS_LINK } from '../subscription-ui.constants';
import { featureGuard } from './feature-guard';

/** Opens the billing runs only where `FEATURE_SUBSCRIPTION_BILLING` is on too; otherwise they lead to the list. */
export const subscriptionBillingGuard: CanActivateFn = featureGuard(SUBSCRIPTION_BILLING_FEATURE, SUBSCRIPTIONS_LINK);
