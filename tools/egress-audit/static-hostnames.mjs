#!/usr/bin/env node
// cspell:words gzip
/**
 * The static half of the egress audit: no code outside the Ever Platform modules names an Ever host
 * or an Ever Platform base URL variable it did not name before the modules, in the sources and in
 * the built web app.
 *
 * Ever hosts are the `ever_owned` names of the harness's never-allowed list (`ever-hosts.json` of
 * `@ever-co/connect-tools`, installed here with `npm ci`) and every name under them. Gauzy names
 * many of them on purpose (the product site, legal pages, documentation, demo accounts, download
 * links): those occurrences are recorded in `static-hostnames.baseline.json`, which may only shrink.
 * A link the owner approved since (`ui-baseline-approved.json`) is not counted in the source files it
 * lists (`sources`, see approved-links.mjs).
 *
 *   node tools/egress-audit/static-hostnames.mjs
 *       the files git tracks (and new files it does not ignore), outside the module directories
 *       (ALLOWED below), against the `code` part of the baseline: per file and host, never more
 *       occurrences than recorded
 *   node tools/egress-audit/static-hostnames.mjs --bundle <dir>
 *       every text file of a built web app (the `/srv/gauzy` of the web app image), against the
 *       `bundle` part: never a host that is not recorded (file names and counts change with every
 *       build; a new host does not), unless the shipped sources of a module's web part name it (the
 *       module's own host: module and core code share the bundle's chunks; see moduleHosts)
 *   node tools/egress-audit/static-hostnames.mjs --check-shrink <file>
 *       the baseline only lost entries (or occurrences) since the base of the change, <file>
 *       being the baseline at the base (git show <base>:tools/egress-audit/static-hostnames.baseline.json)
 *   node tools/egress-audit/static-hostnames.mjs --write [--bundle <dir>] [--first-version]
 *       rewrites the baseline from the tree (or the bundle); refuses to grow it unless
 *       --first-version (the change that adds the baseline)
 *   node tools/egress-audit/static-hostnames.mjs --fixture <dir>
 *       scans <dir> as a tree of its own with an empty baseline (the known-bad fixture)
 *
 * Exit 0 when clean, 1 naming every new occurrence, 2 on a usage error.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostsInText, isEverOwned, loadEverHosts, normaliseHost } from '@ever-co/connect-tools/egress-audit/hosts';
import { readApprovedLinks, withoutApprovedLinks } from './approved-links.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const BASELINE_FILE = join(HERE, 'static-hostnames.baseline.json');

/** The Ever Platform modules: they may name Ever hosts. */
export const MODULES = [
	'packages/plugins/ever-connect/',
	'packages/plugins/ever-connect-ui/',
	'packages/plugins/ever-stats/',
	'packages/plugins/ever-stats-ui/',
	'packages/plugins/ever-instance/'
];

/** Prose and tests: they never ship. */
const NOT_SHIPPED = ['**/*.md', '**/*.spec.ts', '**/*.e2e-spec.ts', '**/*.test.*'];

/**
 * Where an Ever host may be named: the modules themselves, their docs, the audit and its checks,
 * prose (Markdown) and tests, and the external uptime monitor. Everything else is core code.
 *
 * The uptime monitor is named by its exact path. Like the tests, it never ships: it is a scheduled CI
 * job on a GitHub-hosted runner that probes Gauzy's own production hosts from outside, and its only
 * job is to name them, so a baseline that may only shrink would stop it from ever watching a new
 * one. The other workflows stay in the scan: they build and deploy the images, and a host they name
 * can end up inside one.
 */
export const ALLOWED = [
	...MODULES,
	'tools/egress-audit/',
	'tools/ever-platform/',
	...NOT_SHIPPED,
	'apps/gauzy-e2e/',
	'.github/workflows/external-uptime-monitor.yml',
	// The legal documents vendored from the `@ever-co/legal` Markdown corpus by
	// `packages/plugins/legal-ui/scripts/sync-legal-content.mjs` (`*.generated.ts`): prose the legal
	// pages render, with the publisher's addresses and links in it, never a call. Exempt for the same
	// reason as Markdown; a re-sync of the corpus would otherwise trip a baseline that may only shrink.
	'**/legal-ui/src/lib/content/*.generated.ts'
];

/** The Ever Platform base URL variables: only the modules read them. */
export const VARIABLES = ['EVER_PLATFORM_API_URL', 'EVER_STATS_API_URL'];

/** Files that hold code or configuration a build or a container reads. */
const TEXT =
	/\.(m?[jt]sx?|cjs|cts|mts|json|ya?ml|html?|s?css|less|hbs|mjml|ejs|env|sample|example|conf|toml|xml|sh|webmanifest)$|(^|\/)(Dockerfile[^/]*|\.env[^/]*)$/;

/** Lock files name package registries, never a host the product calls. */
const SKIP = /(^|\/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml)$/;

/** A minimal glob: `dir/` prefixes and `**\/*.ext` suffix patterns. */
export function allowed(file, patterns = ALLOWED) {
	return patterns.some((p) => {
		if (p.startsWith('**/')) {
			const quote = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
			const tail = p.slice(3).split('*').map(quote).join('[^/]*');
			return new RegExp(`(^|/)${tail}$`).test(file);
		}
		return p.endsWith('/') ? file.startsWith(p) : file === p;
	});
}

/** The Ever hosts and base URL variables a text names, with their counts. */
export function occurrences(text, lists = loadEverHosts()) {
	let counts = {};
	const add = (key) => (counts[key] = (counts[key] ?? 0) + 1);
	for (const host of hostsInText(text)) if (isEverOwned(host, lists)) add(normaliseHost(host));
	for (const variable of VARIABLES)
		for (let n = text.split(new RegExp(String.raw`\b${variable}\b`)).length - 1; n > 0; n--) add(variable);
	return counts;
}

/** Code-unit order (what Array#sort does without a compare function), stated explicitly. */
export function byCodeUnit(a, b) {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

/** Directories that hold no source of the product: dependencies, build output, caches. */
const SKIP_DIRS = new Set([
	'node_modules',
	'.git',
	'dist',
	'build',
	'out-tsc',
	'coverage',
	'.angular',
	'.nx',
	'.cache',
	'tmp'
]);

/** Every file under `root`, outside SKIP_DIRS: a tree that is not a git work tree (the fixtures, a source archive). */
function walk(root, skip = SKIP_DIRS) {
	const out = [];
	const visit = (dir) => {
		for (const name of readdirSync(dir)) {
			if (skip.has(name)) continue;
			const p = join(dir, name);
			if (statSync(p).isDirectory()) visit(p);
			else out.push(relative(root, p).split(sep).join('/'));
		}
	};
	visit(root);
	return out.sort(byCodeUnit);
}

/**
 * The source files of the work tree at `root`: those git tracks and the new ones it does not ignore, outside
 * SKIP_DIRS, as in a CI checkout. A local checkout also holds files git ignores because they are generated (the web
 * app's `environment*.ts`, written from `.env`): they are not source, never reach CI, and would fail the scan only
 * there. Outside a git work tree, or without git, every file under `root` (`walk`).
 */
export function sourceFiles(root, skip = SKIP_DIRS) {
	let listed;
	try {
		listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
			cwd: root,
			encoding: 'utf8',
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'ignore']
		});
	} catch {
		return walk(root, skip);
	}
	// `--cached` lists a file once per merge stage while a conflict is unresolved.
	return [...new Set(listed.split('\0').filter(Boolean))]
		.filter((file) => !file.split('/').some((part) => skip.has(part)))
		.sort(byCodeUnit);
}

/** `{file: {host: count}}` of the core code under `root` (outside ALLOWED), without the `approved` links. */
export function scanCode(root, { patterns = ALLOWED, files = sourceFiles(root), approved = readApprovedLinks() } = {}) {
	const lists = loadEverHosts();
	const found = {};
	for (const file of files) {
		if (!TEXT.test(file) || SKIP.test(file) || allowed(file, patterns)) continue;
		let text;
		try {
			text = readFileSync(join(root, file), 'utf8');
		} catch {
			continue; // a file deleted in the working copy
		}
		const counts = occurrences(withoutApprovedLinks(file, text, approved), lists);
		if (Object.keys(counts).length) found[file] = counts;
	}
	return found;
}

/** The sorted Ever hosts and variables named anywhere in a built web app. */
export function scanBundle(dir) {
	const lists = loadEverHosts();
	const hosts = new Set();
	for (const file of walk(dir, new Set())) {
		if (!/\.(m?js|html?|css|json|txt|webmanifest|svg)$/.test(file)) continue;
		for (const key of Object.keys(occurrences(readFileSync(join(dir, file), 'utf8'), lists))) hosts.add(key);
	}
	return [...hosts].sort(byCodeUnit);
}

/** The modules the web app ships: their web parts (a web part never imports a server module). */
export const UI_MODULES = MODULES.filter((p) => p.endsWith('-ui/'));

/**
 * Whether the web app build compiles `file` of a module's web part: under its `src/`, not its tests, prose or
 * test setup. The package's own files (package.json, jest and lint configs, tsconfigs, .env.test) never ship.
 */
export const shippedByWebPart = (file) =>
	UI_MODULES.some((module) => file.startsWith(`${module}src/`)) &&
	!/(^|\/)test-setup\.[cm]?[jt]s$/.test(file) &&
	!allowed(file, NOT_SHIPPED);

/**
 * The sorted Ever hosts and variables that the shipped sources of the modules' web parts name (not their tests
 * or prose). The built web app holds module code and core code in the same chunks, so the bundle scan cannot
 * tell them apart by file: a host these sources name is the module's own and passes there. The source scan,
 * which can tell them apart, holds core code to the baseline. What the bundle scan adds is a host from neither:
 * one the build puts in (configuration, environment, a dependency).
 */
export function moduleHosts(root, { files = sourceFiles(root) } = {}) {
	const lists = loadEverHosts();
	const hosts = new Set();
	for (const file of files) {
		if (!TEXT.test(file) || SKIP.test(file) || !shippedByWebPart(file)) continue;
		let text;
		try {
			text = readFileSync(join(root, file), 'utf8');
		} catch {
			continue; // a file deleted in the working copy
		}
		for (const key of Object.keys(occurrences(text, lists))) hosts.add(key);
	}
	return [...hosts].sort(byCodeUnit);
}

/** What `found` has beyond `baseline` (both `{file: {host: count}}`): `file host now (recorded n)`. */
export function codeGrowth(found, baseline = {}) {
	const out = [];
	for (const [file, counts] of Object.entries(found))
		for (const [host, count] of Object.entries(counts)) {
			const recorded = baseline[file]?.[host] ?? 0;
			if (count > recorded) out.push(`${file}: ${host} x${count} (recorded: ${recorded})`);
		}
	return out;
}

/** The hosts of `found` that `recorded` does not have. */
export const bundleGrowth = (found, recorded = []) => found.filter((host) => !recorded.includes(host));

/**
 * The bundle hosts `--write --bundle` records: every recorded host the bundle still names (core code may name it
 * too, even when a module's web part also does), and of the others only those no module's web part names.
 */
export const bundleHostsToRecord = (found, recorded = [], own = []) =>
	found.filter((host) => recorded.includes(host) || !own.includes(host));

export function readBaseline(file = BASELINE_FILE) {
	if (!existsSync(file)) return { code: {}, bundle: { hosts: [] } };
	const data = JSON.parse(readFileSync(file, 'utf8'));
	return { ...data, code: data.code ?? {}, bundle: { hosts: data.bundle?.hosts ?? [], ...data.bundle } };
}

const DESCRIPTION =
	'Ever hosts (and Ever Platform base URL variables) that Gauzy code outside the Ever Platform modules named before the modules: the product site, legal pages, documentation, demo accounts, downloads. Written by `node tools/egress-audit/static-hostnames.mjs --write`; it may only shrink (checked against the base of every pull request). `code`: per tracked file and host, the occurrences; `bundle`: the hosts the built web app names.';

function writeBaseline(next, file = BASELINE_FILE) {
	const sorted = Object.fromEntries(
		Object.keys(next.code)
			.sort(byCodeUnit)
			.map((f) => [f, Object.fromEntries(Object.entries(next.code[f]).sort(([a], [b]) => byCodeUnit(a, b)))])
	);
	const body = {
		description: DESCRIPTION,
		code: sorted,
		bundle: {
			...(next.bundle.image ? { image: next.bundle.image } : {}),
			hosts: [...next.bundle.hosts].sort(byCodeUnit)
		}
	};
	writeFileSync(file, `${JSON.stringify(body, null, '\t')}\n`);
}

export function main(
	argv,
	{ log = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}
) {
	const arg = (name) => {
		const i = argv.indexOf(`--${name}`);
		return i >= 0 ? argv[i + 1] : undefined;
	};
	const flag = (name) => argv.includes(`--${name}`);
	const root = resolve(arg('root') ?? REPO_ROOT);

	if (flag('fixture')) {
		const dir = resolve(arg('fixture') ?? '');
		const growth = codeGrowth(scanCode(dir, { patterns: [], files: walk(dir), approved: [] }), {});
		if (growth.length) {
			err(`static-hostnames: Ever hosts outside the Ever Platform modules:\n  ${growth.join('\n  ')}`);
			return 1;
		}
		log('static-hostnames: ok (fixture)');
		return 0;
	}

	const baseline = readBaseline();

	if (flag('check-shrink')) {
		// The baseline as it is at the base of the change (`git show <base>:<path> > file`); a missing
		// or empty file means the baseline is new.
		const baseFile = arg('check-shrink');
		if (!baseFile) {
			err('static-hostnames: --check-shrink <the baseline file at the base>');
			return 2;
		}
		let before = null;
		try {
			const text = existsSync(resolve(baseFile)) ? readFileSync(resolve(baseFile), 'utf8') : '';
			before = text.trim() ? JSON.parse(text) : null;
		} catch (error) {
			err(`static-hostnames: ${baseFile} could not be read: ${error.message}`);
			return 2;
		}
		const ref = 'the base';
		if (!before) {
			log('static-hostnames: the baseline is new (its first version)');
			return 0;
		}
		const grown = [
			...codeGrowth(baseline.code, before.code ?? {}),
			...bundleGrowth(baseline.bundle.hosts, before.bundle?.hosts ?? []).map((h) => `bundle: ${h}`)
		];
		if (grown.length) {
			err(`static-hostnames: the baseline may only shrink; grown since ${ref}:\n  ${grown.join('\n  ')}`);
			return 1;
		}
		log(`static-hostnames: the baseline only shrank since ${ref}`);
		return 0;
	}

	const bundleDir = arg('bundle');
	if (flag('write')) {
		const next = { code: baseline.code, bundle: baseline.bundle };
		let grown;
		if (bundleDir) {
			// A new host a module's web part names passes by itself (moduleHosts) and is not recorded; a recorded
			// host stays while the bundle names it, since core code may name it as well.
			const hosts = bundleHostsToRecord(scanBundle(resolve(bundleDir)), baseline.bundle.hosts, moduleHosts(root));
			next.bundle = { hosts, ...(arg('image') ? { image: arg('image') } : {}) };
			grown = bundleGrowth(next.bundle.hosts, baseline.bundle.hosts);
		} else {
			next.code = scanCode(root);
			grown = codeGrowth(next.code, baseline.code);
		}
		if (grown.length && !flag('first-version') && existsSync(BASELINE_FILE)) {
			err(`static-hostnames: --write would grow the baseline (it may only shrink):\n  ${grown.join('\n  ')}`);
			return 1;
		}
		writeBaseline(next);
		log(`static-hostnames: wrote ${relative(root, BASELINE_FILE)}`);
		return 0;
	}

	if (bundleDir) {
		const found = scanBundle(resolve(bundleDir));
		const own = moduleHosts(root);
		const grown = bundleGrowth(found, [...baseline.bundle.hosts, ...own]);
		if (grown.length) {
			err(
				`static-hostnames: the built web app names Ever hosts the baseline does not have and no module's web part names (core code must not call or link Ever hosts; the modules' own hosts come from the modules):\n  ${grown.join('\n  ')}`
			);
			return 1;
		}
		const recorded = found.filter((host) => baseline.bundle.hosts.includes(host)).length;
		log(
			`static-hostnames: ok (bundle: ${found.length} Ever host(s): ${recorded} recorded, ${found.length - recorded} named by the modules' web parts)`
		);
		return 0;
	}

	const found = scanCode(root);
	const grown = codeGrowth(found, baseline.code);
	if (grown.length) {
		err(
			`static-hostnames: Ever hosts (or Ever Platform base URL variables) outside the Ever Platform modules that the baseline does not have. Only the modules (${ALLOWED.slice(0, 5).join(', ')}) may name them; move the call into a module:\n  ${grown.join('\n  ')}`
		);
		return 1;
	}
	const files = Object.keys(found).length;
	log(`static-hostnames: ok (${files} core file(s) name Ever hosts, none beyond the baseline)`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exit(main(process.argv.slice(2)));
