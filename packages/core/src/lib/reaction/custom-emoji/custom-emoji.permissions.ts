import { PermissionsEnum } from '@gauzy/contracts';

/**
 * The discussions plugin's manage permission. The plugin contributes it with its default grants; core names its value
 * only, so the custom emoji routes accept it whether that plugin is loaded or not (not loaded, no role holds it).
 */
export const DISCUSSIONS_MANAGE_PERMISSION = 'DISCUSSIONS_MANAGE' as PermissionsEnum;
