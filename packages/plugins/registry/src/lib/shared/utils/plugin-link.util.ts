import { BadRequestException } from '@nestjs/common';
import { isURL } from 'class-validator';

/** What a plugin's homepage and repository may be: a web address, since the store opens them as links. */
export const PLUGIN_LINK_OPTIONS = { protocols: ['http', 'https'], require_protocol: true, require_tld: false };

/** The addresses a plugin page links to. */
export interface IPluginLinks {
	homepage?: string;
	repository?: string;
}

/** Whether a link was given: a form sends an empty one to leave it out, or to clear it. */
export function isPluginLinkGiven(link: unknown): boolean {
	return link !== undefined && link !== null && link !== '';
}

/**
 * Refuses a new homepage or repository that is no web address.
 *
 * A stored value sent back as it is passes: an edit form returns every field of the plugin, and a plugin published
 * before the addresses were checked must stay editable.
 *
 * @param changes - The links as the request states them.
 * @param stored - The plugin as it is stored.
 * @throws BadRequestException if a changed link is no http or https address.
 */
export function assertPluginLinks(changes: IPluginLinks, stored: IPluginLinks): void {
	assertPluginLink('Homepage', changes.homepage, stored.homepage);
	assertPluginLink('Repository', changes.repository, stored.repository);
}

function assertPluginLink(name: string, link: unknown, stored: unknown): void {
	if (!isPluginLinkGiven(link) || link === stored) {
		return;
	}
	if (typeof link !== 'string' || !isURL(link, PLUGIN_LINK_OPTIONS)) {
		throw new BadRequestException(`${name} must be a valid http or https URL`);
	}
}
