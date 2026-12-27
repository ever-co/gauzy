/**
 * The owner-approved exception to "ui-baseline.json may only shrink": a link the owner decided to
 * accept on routes the browser walk already records, listed in ui-baseline-approved.json with the
 * decision it rests on.
 *
 * The two checks that look at the entries a change adds (check-baseline-rewalk.mjs while
 * BASELINE_REWALK is 'true', check-baseline-legal.mjs otherwise) also accept an added entry that one
 * of these links covers: the same attribute and URL, on a route the link lists (`routes`) or under
 * the path it names (`route_prefix`, the path itself and every route below it) and in the route list
 * (ui-routes.json). Anything else they refused before is still refused. An entry excuses only that
 * link on that route, never a lookup or a request, and the list itself only grows with the owner's
 * decision, cited in each link's `approved`.
 *
 * A link may also name the source files that write it (`sources`): the static scan
 * (static-hostnames.mjs) then leaves exactly that URL out of its count in exactly those files. Another
 * address on the same host, or the same URL in another file, still counts.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const APPROVED_FILE = join(HERE, 'ui-baseline-approved.json');
export const ROUTES_FILE = join(HERE, 'ui-routes.json');

/** Whether a value is a non-empty string. */
const text = (value) => typeof value === 'string' && value.trim().length > 0;

/**
 * The approved links of a parsed ui-baseline-approved.json. Throws on a link that is not exactly one
 * absolute https URL with an attribute, a reason, the decision it rests on, and either a non-empty
 * list of routes or a route prefix: a malformed list excuses nothing.
 */
export function approvedLinks(document) {
	const links = document?.links;
	if (!Array.isArray(links)) throw new Error('ui-baseline-approved.json: `links` must be an array');
	return links.map((link, i) => {
		const where = `ui-baseline-approved.json links[${i}]`;
		if (!text(link?.attribute)) throw new Error(`${where}: \`attribute\` is required`);
		let url;
		try {
			url = new URL(link.url);
		} catch {
			throw new Error(`${where}: \`url\` must be an absolute URL`);
		}
		if (url.protocol !== 'https:' || url.href !== link.url)
			throw new Error(`${where}: \`url\` must be an https URL written as the browser leg records it`);
		if (!text(link.reason)) throw new Error(`${where}: \`reason\` is required`);
		if (!text(link.approved)) throw new Error(`${where}: \`approved\` must cite the owner's decision`);
		const hasRoutes = link.routes !== undefined;
		const hasPrefix = link.route_prefix !== undefined;
		if (hasRoutes === hasPrefix) throw new Error(`${where}: give either \`routes\` or \`route_prefix\``);
		if (hasRoutes && (!Array.isArray(link.routes) || link.routes.length === 0 || !link.routes.every(text)))
			throw new Error(`${where}: \`routes\` must be a non-empty list of routes`);
		if (hasPrefix && (!text(link.route_prefix) || !link.route_prefix.startsWith('/') || link.route_prefix === '/'))
			throw new Error(`${where}: \`route_prefix\` must be a path below /`);
		if (
			link.sources !== undefined &&
			(!Array.isArray(link.sources) || !link.sources.length || !link.sources.every(text))
		)
			throw new Error(`${where}: \`sources\` must be a non-empty list of files`);
		return Object.freeze({ ...link });
	});
}

/** The paths of a parsed ui-routes.json. Throws when it has no list of routes: a malformed list excuses nothing. */
export function routePaths(document) {
	if (!Array.isArray(document?.routes)) throw new Error('ui-routes.json: `routes` must be an array');
	return new Set(document.routes.map((route) => route?.path).filter(text));
}

/** Whether a route is a link's: listed, or the prefix itself or a route below it. */
export function inScope(link, route) {
	if (link.routes) return link.routes.includes(route);
	return route === link.route_prefix || route.startsWith(`${link.route_prefix}/`);
}

/** Whether an approved link covers an entry: same attribute and URL, on a route of the route list in its scope. */
export function approvedCovers(entry, links, routes) {
	if (!routes.has(entry.route)) return false;
	return links.some(
		(link) => link.attribute === entry.attribute && link.url === entry.url && inScope(link, entry.route)
	);
}

/** Where a URL ends in source code: at a quote, white space or the end. `https://ever.co/tos` does not cover `https://ever.co/tos/versions`. */
const URL_ENDS = '(?=["\'`\\s]|$)';

/** The text of a source file without the approved links that name that file (`sources`). */
export function withoutApprovedLinks(file, content, links) {
	return links
		.filter((link) => link.sources?.includes(file))
		.reduce((rest, { url }) => {
			const literal = url.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
			return rest.replace(new RegExp(literal + URL_ENDS, 'g'), '');
		}, content);
}

/** The approved links of the file next to this module. */
export const readApprovedLinks = (approvedFile = APPROVED_FILE) =>
	approvedLinks(JSON.parse(readFileSync(approvedFile, 'utf8')));

/** The cover test the checks use, read from the files next to this module. */
export function loadApproved(approvedFile = APPROVED_FILE, routesFile = ROUTES_FILE) {
	const links = readApprovedLinks(approvedFile);
	const routes = routePaths(JSON.parse(readFileSync(routesFile, 'utf8')));
	return (entry) => approvedCovers(entry, links, routes);
}
