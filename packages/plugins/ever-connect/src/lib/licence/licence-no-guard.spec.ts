import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { buildLicenceSummary } from './licence-summary';

/**
 * The licence summary only suggests. On a self-hosted installation nothing is required, blocked or
 * degraded: these checks fail when someone starts using the summary, the count or the number 25 to
 * refuse, hold or limit anything (adding an employee or an agent above all).
 */
const LICENCE = __dirname;
const PLUGIN_LIB = join(__dirname, '..');
const PACKAGES = join(__dirname, '../../../../..');
const CORE_LIB = join(PACKAGES, 'core', 'src', 'lib');

/** The names of the summary: whatever reads one of them reads the licence state. */
const LICENCE_NAMES = [
	'buildLicenceSummary',
	'EverConnectLicenceSummaryService',
	'EverConnectLicenceMembers',
	'EverConnectLicenceSource',
	'EVER_CONNECT_LICENCE_SOURCE',
	'LICENCE_INCLUDED_MEMBERS',
	'instanceLicence',
	'licence-summary',
	'licence-members'
];

/** What a refusal would be built with: none of it belongs in a summary that only informs. */
const REFUSALS: Array<[string, RegExp]> = [
	['a guard', /\bCanActivate\b|\bcanActivate\s*\(/],
	['an interceptor', /\bNestInterceptor\b|\bintercept\s*\(/],
	['a middleware', /\bNestMiddleware\b/],
	[
		'an entity subscriber',
		/\bEventSubscriber\b|\bEntitySubscriberInterface\b|\bbeforeInsert\b|\bbeforeEntityCreate\b/
	],
	['a command or event handler', /\bCommandHandler\b|\bEventsHandler\b|\bICommandHandler\b/],
	['a route that writes', /@(Post|Put|Patch|Delete)\s*\(/],
	['a payment or limit refusal', /\bPaymentRequiredException\b|\bHttpStatus\.PAYMENT_REQUIRED\b|\b402\b/],
	[
		'a write to the database',
		/\b(INSERT INTO|UPDATE |DELETE FROM)\b|\.(save|insert|update|delete|remove|softDelete)\s*\(/
	]
];

function sources(root: string): Array<{ path: string; text: string }> {
	const out: Array<{ path: string; text: string }> = [];
	for (const entry of readdirSync(root)) {
		const path = join(root, entry);
		if (statSync(path).isDirectory()) {
			if (entry !== 'fixtures' && entry !== 'node_modules') out.push(...sources(path));
		} else if (/\.ts$/.test(entry) && !/\.spec\.ts$/.test(entry)) {
			out.push({ path, text: readFileSync(path, 'utf8') });
		}
	}
	return out;
}

const uses = (files: Array<{ path: string; text: string }>, names: string[]) =>
	files.flatMap(({ path, text }) => names.filter((name) => text.includes(name)).map((name) => `${path}: ${name}`));

const refusals = (files: Array<{ path: string; text: string }>) =>
	files.flatMap(({ path, text }) => REFUSALS.filter(([, re]) => re.test(text)).map(([name]) => `${path}: ${name}`));

describe('the licence summary never blocks anything', () => {
	const licence = sources(LICENCE);

	it('its own files are a read-only route, a count and pure functions', () => {
		expect(licence.map(({ path }) => path.slice(LICENCE.length + 1)).sort()).toEqual([
			'licence-members.ts',
			'licence-source.ts',
			'licence-summary.controller.ts',
			'licence-summary.module.ts',
			'licence-summary.plugin.ts',
			'licence-summary.service.ts',
			'licence-summary.ts'
		]);
		expect(refusals(licence)).toEqual([]);
	});

	it('the only answers that are not the summary: 403 without a tenant user, 404 to a tenant that does not run the installation', () => {
		const thrown = licence.flatMap(({ path, text }) =>
			[...text.matchAll(/throw new (\w+)\(/g)].map((match) => `${path.slice(LICENCE.length + 1)}: ${match[1]}`)
		);
		expect(thrown.sort()).toEqual([
			'licence-summary.service.ts: ForbiddenException',
			'licence-summary.service.ts: NotFoundException'
		]);
	});

	it('nothing else in the plugin reads the summary: only the module wiring and the document read know it', () => {
		const others = sources(PLUGIN_LIB).filter(({ path }) => !path.startsWith(LICENCE + sep));
		const readers = uses(others, LICENCE_NAMES).map((line) => line.slice(PLUGIN_LIB.length + 1));
		expect(readers.sort()).toEqual(
			[
				// Provides the stored connection to the summary (and exports the token).
				'ever-connect.module.ts: EVER_CONNECT_LICENCE_SOURCE',
				'ever-connect.module.ts: EverConnectLicenceSource',
				'ever-connect.module.ts: licence-summary',
				// `instanceLicence()` itself: the read of the stored document, with the type of its answer.
				'ever-connect-entitlement.service.ts: instanceLicence',
				'ever-connect-entitlement.service.ts: licence-summary'
			].sort()
		);
	});

	it('nothing that adds an employee, an agent, a user or an invitation knows of a licence', () => {
		// Gauzy's core cannot import this plugin at all (the import boundary of the repository); these are
		// the folders every way of adding a member goes through, read for any word of it.
		const folders = [
			'employee',
			'invite',
			'user',
			'user-organization',
			'organization-team-employee',
			'auth',
			'tenant'
		];
		const present = folders.map((folder) => join(CORE_LIB, folder)).filter((folder) => existsSync(folder));
		expect(present.length).toBe(folders.length);
		const files = present.flatMap((folder) => sources(folder));
		expect(files.length).toBeGreaterThan(50);
		const words = [
			...LICENCE_NAMES,
			'plugin-ever-connect',
			'licenceSummary',
			'LicenceSummary',
			'licence_ids',
			'limits.members',
			'membersLimit'
		];
		expect(uses(files, words)).toEqual([]);
	});

	it('would catch a planted refusal (control)', () => {
		expect(
			refusals([
				{
					path: 'planted.guard.ts',
					text: 'export class MembersLimitGuard implements CanActivate { canActivate() { throw new PaymentRequiredException(); } }'
				}
			])
		).toEqual(['planted.guard.ts: a guard', 'planted.guard.ts: a payment or limit refusal']);
		expect(
			uses(
				[
					{
						path: 'employee.create.handler.ts',
						text: 'if (count > LICENCE_INCLUDED_MEMBERS) throw new Error();'
					}
				],
				LICENCE_NAMES
			)
		).toHaveLength(1);
	});

	// However many members there are, with or without a licence, the summary has an answer and it is a
	// suggestion at most: there is no state that means "refused".
	it.each([[26], [100], [2_500], [1_000_000]])(
		'%i members without a licence: a suggestion, never a refusal',
		(employees) => {
			for (const connection of [
				null,
				{ connected: false, handle: null, document: null },
				{ connected: true, handle: 'acme', document: null }
			]) {
				const summary = buildLicenceSummary({
					cloud: false,
					connectAvailable: connection !== null,
					product: 'gauzy',
					members: { employees, agents: 0 },
					connection
				});
				expect(['not_connected', 'no_licence']).toContain(summary.state);
				expect(summary.members.used).toBe(employees);
				expect(summary.notice).toEqual({
					kind: 'no_licence',
					members: employees,
					covered: 25,
					extra: employees - 25
				});
				expect(Object.keys(summary).sort()).toEqual(
					[
						'connectAvailable',
						'connected',
						'licence',
						'links',
						'members',
						'notice',
						'pricing',
						'selfHosted',
						'state'
					].sort()
				);
			}
		}
	);
});
