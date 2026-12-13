import { maskSecret } from '../decorators/is-secret';
import { nonSecretSettingKeys } from '../../integration-setting/integration-setting.utils';

/**
 * The members `IntegrationSettingSubscriber` adds to a setting when it is loaded. On a real `IntegrationSetting`
 * class-transformer answers them as `settingsName` / `settingsValue`; on a prototype-less row they would be answered
 * under their own names, next to the stored value.
 */
const WRAPPED_SETTING_KEYS: ReadonlyArray<string> = ['wrapSecretKey', 'wrapSecretValue'];

/**
 * Masks the credential of one serialized integration setting, in place.
 *
 * Every integration stores its OAuth tokens, API keys and client secrets in `IntegrationSetting.settingsValue`.
 * `IntegrationSettingSubscriber` masks that value on a real entity, which class-transformer then answers in place of
 * the stored one; a row that reaches the response without the entity prototype skips both steps. That is what
 * `CrudService.serialize()` hands back under `DB_ORM=mikro-orm` (`wrap(entity).toJSON()`), so this walk masks the
 * value there too.
 *
 * `settingsValue` is a member of integration settings alone, so any node that carries it is one. The policy is the
 * subscriber's: default-deny, a value stays readable only when its `settingsName` is on `nonSecretSettingKeys`, and a
 * row without a name is masked. Masking is idempotent, so a value the subscriber already masked comes out unchanged.
 *
 * @param node A plain object of a response body.
 */
export function scrubIntegrationSettingSecret(node: Record<string, unknown>): void {
	if (!('settingsValue' in node)) {
		return;
	}
	const { settingsName, settingsValue } = node;
	const isPublic = typeof settingsName === 'string' && nonSecretSettingKeys.includes(settingsName);

	if (typeof settingsValue === 'string' && !isPublic) {
		node['settingsValue'] = maskSecret(settingsValue);
	}
	for (const key of WRAPPED_SETTING_KEYS) {
		delete node[key];
	}
}
