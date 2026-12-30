import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Two rules on the plugin's own sources (specs and test fixtures excluded):
 *
 * - the install source is declared, never guessed: no source reads a payment key, the demo switch,
 *   a cloud provider variable, the container path, the desktop switch or the hostname;
 * - every request goes through the SDK's client: no other HTTP client, no `fetch(` and no socket
 *   module in the plugin's own code. The named exceptions are the App Launcher's reads
 *   (`launcher/launcher-reads.ts`), two Ever Platform reads the operation table of the pinned SDK
 *   release does not carry yet, and Ever Works' public catalog, made under the SDK transport's rules
 *   and only to their fixed paths (checked below), plus the optional consultation transport while
 *   the pinned SDK lacks its dedicated grant operation. Both are pinned to specific paths below.
 */
const INFERENCES = [
	'STRIPE_SECRET_KEY',
	'process.env.DEMO',
	"process.env['DEMO']",
	'CLOUD_PROVIDER',
	'/srv/gauzy',
	'IS_ELECTRON',
	'GAUZY_CLOUD_ENDPOINT',
	'os.hostname',
	'hostname()'
];

const CLIENTS: Array<[string, RegExp]> = [
	['@nestjs/axios', /from\s+['"]@nestjs\/axios['"]/],
	['axios', /from\s+['"]axios['"]/],
	['undici', /from\s+['"]undici['"]/],
	['fetch(', /\bfetch\s*\(/],
	// The global `fetch` itself, called or handed on (its type, `typeof globalThis.fetch`, is not a use).
	['globalThis.fetch', /(?<!typeof\s+)\bglobalThis\.fetch\b/],
	['node:http(s)/net/tls/dgram', /from\s+['"](node:)?(https?|net|tls|dgram|http2)['"]/]
];

/** These transports are the only exceptions to the pinned SDK (see above). */
const LAUNCHER_READS = join('ever-connect', 'src', 'lib', 'launcher', 'launcher-reads.ts');
const CONSULTATION = join('ever-connect', 'src', 'lib', 'app-client', 'consultation.ts');

export function sources(root: string): Array<{ path: string; text: string }> {
	const out: Array<{ path: string; text: string }> = [];
	for (const entry of readdirSync(root)) {
		const path = join(root, entry);
		if (statSync(path).isDirectory()) {
			if (entry !== 'fixtures') out.push(...sources(path));
		} else if (/\.(ts|html)$/.test(entry) && !/\.spec\.ts$/.test(entry)) {
			out.push({ path, text: readFileSync(path, 'utf8') });
		}
	}
	return out;
}

export function inferences(files: Array<{ path: string; text: string }>): string[] {
	return files.flatMap(({ path, text }) =>
		INFERENCES.filter((needle) => text.includes(needle)).map((needle) => `${path}: ${needle}`)
	);
}

export function clients(files: Array<{ path: string; text: string }>): string[] {
	return files.flatMap(({ path, text }) =>
		CLIENTS.filter(([, re]) => re.test(text)).map(([name]) => `${path}: ${name}`)
	);
}

describe('ever-connect sources', () => {
	const roots = ['ever-connect', 'ever-connect-ui'].map((name) => join(__dirname, '../../..', name, 'src'));
	const files = roots.flatMap((root) => {
		try {
			return sources(root);
		} catch {
			return [];
		}
	});

	it('never infer the install source', () => {
		expect(files.length).toBeGreaterThan(20);
		expect(inferences(files)).toEqual([]);
	});

	it('calls Ever Platform through the SDK except for the two fixed transports', () => {
		const api = files.filter(({ path }) => path.includes(join('plugins', 'ever-connect', 'src')));
		expect(
			clients(api.filter(({ path }) => !path.endsWith(LAUNCHER_READS) && !path.endsWith(CONSULTATION)))
		).toEqual([]);
	});

	it('limits consultation egress to the grant, run, profile and delivery APIs', () => {
		const source = files.find(({ path }) => path.endsWith(CONSULTATION))!;
		expect(clients([source])).toEqual([`${source.path}: globalThis.fetch`]);
		expect(source.text.match(/\/(?:api|v1)\/[^'"`\s]*/g)?.sort()).toEqual([
			'/v1/app-clients/runs',
			'/v1/inference/organizations/',
			'/v1/ingest/deliveries',
			'/v1/instances/me/tenant-links/'
		]);
		expect(source.text).toContain("redirect: 'error'");
	});

	it('the App Launcher reads use one fetch of their own, and only their three fixed paths', () => {
		const reads = files.find(({ path }) => path.endsWith(LAUNCHER_READS));
		expect(reads).toBeDefined();
		expect(clients([reads])).toEqual([`${reads.path}: fetch(`, `${reads.path}: globalThis.fetch`]);
		// The code without its comments: every path it can send to.
		const code = reads.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
		const paths = [...code.matchAll(/(\/(?:api|v1)\/[^`'"\s]*)/g)].map((match) => match[1]);
		expect(paths.sort()).toEqual([
			'/api/app-launcher/platforms',
			'/v1/orgs/${this.segment(org)}/apps?limit=${APPS_PAGE_SIZE}',
			'/v1/orgs/${this.segment(org)}/installs'
		]);
	});

	it('would catch a planted read or call (control)', () => {
		expect(
			inferences([{ path: 'planted.ts', text: "const cloud = !!process.env['STRIPE_SECRET_KEY'];" }])
		).toHaveLength(1);
		expect(clients([{ path: 'planted.ts', text: "await fetch('https://api.ever.co/v1/x');" }])).toHaveLength(1);
		expect(clients([{ path: 'planted.ts', text: "import { HttpService } from '@nestjs/axios';" }])).toHaveLength(1);
	});
});
