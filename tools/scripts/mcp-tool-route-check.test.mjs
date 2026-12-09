/**
 * Cases for mcp-tool-route-check.mjs: what it reads of a tool, and when a tool fails or is only reported.
 * Run: `node --test tools/scripts/mcp-tool-route-check.test.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
	checkToolRoutes,
	controllerRoutes,
	openApiRoutes,
	renderAvailability,
	sourceOf,
	toolSources,
	toolsOf,
	whyUnserved
} from './mcp-tool-route-check.mjs';

const DOCUMENT = {
	paths: {
		'/api/acme-accounts': { get: {}, post: {} },
		'/api/acme-accounts/{id}': { get: {}, put: {}, parameters: [] },
		'/api/acme-accounts/count': { get: {} },
		'/api/employee/{id}': { get: {} }
	}
};
const ROUTES = openApiRoutes(DOCUMENT);
const FILE = 'packages/mcp-server/src/lib/tools/acme-accounts.ts';

/** The tools of one tool source, checked against the document, these tools counted as existing ones. */
function checked(text, existing = []) {
	return checkToolRoutes(toolsOf([sourceOf(FILE, text)]), ROUTES, new Set(existing));
}

const writeTool = (route, extra = '') => `
registerWriteTool(server, {
	name: 'create_acme_refund',
	description: 'Refunds an Acme account.',
	schema: {},
	metadata: { group: 'acme-accounts', permissions: ['ACME_ACCOUNT_EDIT'], derivedEffects: false, ${route} },
	annotations: TOOL_HINTS.write,
	preview: async () => ({ effects: {} }),
	commit: async () => ${extra || '({})'}
});`;

test('a seeded dangling new tool fails the check', () => {
	const result = checked(writeTool("route: { method: 'POST', path: '/api/acme-refunds' }"));

	assert.deepEqual(
		result.failures.map(({ tool, reason }) => [tool, reason]),
		[['create_acme_refund', 'POST /api/acme-refunds: no route']]
	);
});

test('a new tool whose declared route exists passes', () => {
	const result = checked(writeTool("route: { method: 'PUT', path: '/api/acme-accounts/:id' }"));

	assert.deepEqual(result.failures, []);
	assert.equal(result.checked, 1);
});

test('a new tool fails when a route it calls is missing, though its declared route exists', () => {
	const route = "route: { method: 'POST', path: '/api/acme-accounts' }";
	const result = checked(writeTool(route, "apiClient.post('/api/acme-refunds', {})"));

	assert.deepEqual(
		result.failures.map(({ reason }) => reason),
		['POST /api/acme-refunds: no route']
	);
});

test('a new tool fails when it states no route, or is registered without its metadata', () => {
	const unstated = checked(writeTool("feature: 'FEATURE_ACME'"));
	const bare = checked(
		"registerTool(server, 'get_acme_accounts', 'Lists accounts', {}, async () => apiClient.get('/api/acme-accounts'));"
	);

	assert.deepEqual(
		unstated.failures.map(({ reason }) => reason),
		['states no route']
	);
	assert.match(bare.failures[0].reason, /registered without its metadata/);
});

test('a tool whose file imports a database layer fails when it is new, and is reported when it exists', () => {
	const text = `import { DataSource } from 'typeorm';\n${writeTool("route: { method: 'POST', path: '/api/acme-accounts' }")}`;

	const created = checked(text);
	const existing = checked(text, ['create_acme_refund']);

	assert.match(created.failures[0].reason, /imports typeorm: a tool calls a REST route, never the database/);
	assert.deepEqual(existing.failures, []);
	assert.equal(existing.reported.length, 1);
});

test('an existing failing tool is reported, does not fail the build and is written to the availability', () => {
	const text =
		"registerTool(server, 'get_acme_ledgers', 'Lists ledgers', {}, async () => apiClient.get('/api/acme-ledgers'));";

	const result = checked(text, ['get_acme_ledgers']);

	assert.deepEqual(result.failures, []);
	assert.deepEqual(
		result.reported.map(({ tool, reason }) => [tool, reason]),
		[['get_acme_ledgers', 'GET /api/acme-ledgers: no route']]
	);
	assert.deepEqual(result.availability, { get_acme_ledgers: ['GET /api/acme-ledgers: no route'] });
});

test('reads the paths a tool spells: constants, templates, both branches of a condition, the functions it calls', () => {
	const text = `
const ACCOUNTS = '/api/acme-accounts';
const readAccount = (id) => apiClient.get(\`\${ACCOUNTS}/\${id}\`);
export const registerAcmeTools = (server) => {
	registerTool(server, 'get_acme_account', 'Gets an account', {}, async ({ id, counted }) => {
		await readAccount(id);
		return apiClient.get(\`\${ACCOUNTS}/\${counted ? 'count' : 'nowhere'}\`);
	});
};`;
	const [tool] = toolsOf([sourceOf(FILE, text)]);

	assert.deepEqual(
		tool.calls.map((call) => call.label),
		['GET /api/acme-accounts/${}', 'GET /api/acme-accounts/count', 'GET /api/acme-accounts/nowhere']
	);
	assert.equal(checked(text).failures.length, 2);
	assert.deepEqual(
		checked(text, ['get_acme_account']).reported.map(({ reason }) => reason),
		['GET /api/acme-accounts/nowhere: `nowhere` fills {id} of /acme-accounts/{id}']
	);
});

test('a fixed word where the route expects a value serves nothing, unless a route names that word', () => {
	assert.equal(
		whyUnserved({ method: 'GET', segments: ['employee', 'me'] }, ROUTES),
		'`me` fills {id} of /employee/{id}'
	);
	assert.equal(whyUnserved({ method: 'GET', segments: ['acme-accounts', 'count'] }, ROUTES), undefined);
	assert.equal(whyUnserved({ method: 'DELETE', segments: ['acme-accounts', '${}'] }, ROUTES), 'no route');
});

test('reads a tool declared next to a registration made before the conventions', () => {
	const text = `
registerCollaborationTool(server, 'list_acme_notes', 'Lists notes', {}, async () => apiClient.get('/api/acme-accounts'));
declareToolMetadata('list_acme_notes', { group: 'acme-notes', permissions: [PermissionsEnum.ACME_NOTES_VIEW], route: { method: 'GET', path: '/api/acme-accounts' } });`;

	const [tool] = toolsOf([sourceOf(FILE, text)]);

	assert.deepEqual(tool.declaration.permissions, ['ACME_NOTES_VIEW']);
	assert.deepEqual(checked(text).failures, []);
});

test('reads metadata a file shares between its tools: a constant, spread or named', () => {
	const text = `
const ACME = { group: 'acme-accounts', permissions: [] };
const ACCOUNT = { method: 'GET', path: '/api/acme-accounts/:id' };
const metadata = { ...ACME, route: ACCOUNT };
registerReadTool(server, { name: 'get_acme_account', description: 'Gets an account', schema: {}, metadata, read: async () => ({}) });
registerReadTool(server, { name: 'list_acme_accounts', description: 'Lists accounts', schema: {}, metadata: { ...ACME, route: { method: 'GET', path: '/api/acme-ledgers' } }, read: async () => [] });`;

	const result = checked(text);

	assert.deepEqual(
		result.failures.map(({ tool, reason }) => [tool, reason]),
		[['list_acme_accounts', 'GET /api/acme-ledgers: no route']]
	);
});

test('writes the availability as a module, empty when no existing tool failed', () => {
	assert.match(renderAvailability({}), /TOOL_ROUTE_FAILURES: Readonly<Record<string, readonly string\[\]>> = \{\};/);
	assert.match(
		renderAvailability({ get_acme_ledgers: ["GET /api/acme-ledgers: `x` isn't served"] }),
		/get_acme_ledgers: \['GET \/api\/acme-ledgers: `x` isn\\'t served'\]/
	);
});

test('finds a route for every tool of this repository in its controllers, inherited routes included', () => {
	const routes = controllerRoutes();
	const tools = toolsOf(toolSources());
	const existing = JSON.parse(
		readFileSync(new URL('./mcp-tool-route-check.existing-tools.json', import.meta.url), 'utf8')
	);

	const result = checkToolRoutes(tools, routes, new Set(existing));

	assert.ok(routes.length > 3000);
	assert.ok(tools.length >= 330);
	assert.equal(whyUnserved({ method: 'DELETE', segments: ['merchants', '${}', 'soft'] }, routes), undefined);
	assert.deepEqual(result.failures, []);
	assert.deepEqual(result.reported, []);
});
