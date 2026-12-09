import { DynamicModule, Injectable, Logger, Type } from '@nestjs/common';
import {
	PluginConnectorContribution,
	PluginEventTypeContribution,
	PluginInboundHandlerContribution,
	getConnectorContributionsFromPlugins,
	getEventTypeContributionsFromPlugins,
	getInboundHandlerContributionsFromPlugins
} from '@gauzy/plugin';
import {
	IPluginDeclarationReporter,
	PluginDeclarationList,
	PluginDeclarationRegistry
} from './plugin-declaration-list';

/**
 * Registry of the connector manifests, event types and inbound handlers the loaded plugins declare.
 *
 * The registry only unions the declarations; the integration hub is what lists and runs them. Without it loaded the
 * declarations are listed and nothing else reads them.
 */
@Injectable()
export class PluginIntegrationRegistry extends PluginDeclarationRegistry {
	protected readonly logger = new Logger(PluginIntegrationRegistry.name);
	protected readonly noun = 'integration declaration(s)';

	private readonly connectorList = new PluginDeclarationList<PluginConnectorContribution>('connectors');
	private readonly eventTypeList = new PluginDeclarationList<PluginEventTypeContribution>('eventTypes');
	private readonly inboundHandlerList = new PluginDeclarationList<PluginInboundHandlerContribution>(
		'inboundHandlers'
	);

	/**
	 * @returns Every declared connector manifest.
	 */
	connectors(): PluginConnectorContribution[] {
		return this.connectorList.all();
	}

	/**
	 * @returns Every declared event type.
	 */
	eventTypes(): PluginEventTypeContribution[] {
		return this.eventTypeList.all();
	}

	/**
	 * @returns Every declared inbound handler.
	 */
	inboundHandlers(): PluginInboundHandlerContribution[] {
		return this.inboundHandlerList.all();
	}

	/**
	 * @param key A connector key: the `provider` of its integration row.
	 * @returns The manifest, or `undefined` when no plugin declares it.
	 */
	connector(key: string): PluginConnectorContribution | undefined {
		return this.connectorList.find(key);
	}

	/**
	 * @param name An event name.
	 * @returns The event type, or `undefined` when no plugin declares it.
	 */
	eventType(name: string): PluginEventTypeContribution | undefined {
		return this.eventTypeList.find(name);
	}

	/**
	 * @param key An inbound handler key.
	 * @returns The handler declaration, or `undefined` when no plugin declares it.
	 */
	inboundHandler(key: string): PluginInboundHandlerContribution | undefined {
		return this.inboundHandlerList.find(key);
	}

	protected register(plugins: Array<Type<unknown> | DynamicModule>): void {
		for (const { plugin, contribution } of getConnectorContributionsFromPlugins(plugins)) {
			this.connectorList.addAll(plugin, contribution);
		}
		for (const { plugin, contribution } of getEventTypeContributionsFromPlugins(plugins)) {
			this.eventTypeList.addAll(plugin, contribution);
		}
		for (const { plugin, contribution } of getInboundHandlerContributionsFromPlugins(plugins)) {
			this.inboundHandlerList.addAll(plugin, contribution);
		}
	}

	protected lists(): ReadonlyArray<IPluginDeclarationReporter> {
		return [this.connectorList, this.eventTypeList, this.inboundHandlerList];
	}
}
