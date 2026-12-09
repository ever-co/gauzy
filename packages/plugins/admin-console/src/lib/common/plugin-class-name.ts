import { DynamicModule, Type } from '@nestjs/common';

/**
 * The class name a loaded plugin is known by: the module of a dynamic module, or the plugin itself. A class with no
 * name is known as `unknown`, as `@gauzy/plugin` names the contributions it collects from it, so the two match.
 *
 * @param plugin A plugin of the process's configuration.
 */
export function pluginClassName(plugin: DynamicModule | Type<unknown>): string {
	const pluginClass = 'module' in plugin ? plugin.module : plugin;
	return pluginClass.name || 'unknown';
}
