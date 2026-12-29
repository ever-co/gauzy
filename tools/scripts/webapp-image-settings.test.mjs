/**
 * The webapp image is built once and set up when its container starts: `.scripts/configure.ts` compiles `DOCKER_*`
 * placeholders into the bundles, and the entrypoints replace each of them with a variable of the container
 * (`envsubst` + `.deploy/webapp/replacements.sed`). A placeholder without a line in that file reaches the browser as
 * the literal text `DOCKER_…`, and a setting written without a placeholder ignores the container's variable.
 *
 * This holds every placeholder to its line, and reads the generated settings back as the app does: with the image's
 * own defaults and with variables set.
 *
 * Needs `sh` and `sed` (as the image has). Run from the repository root:
 * `node --test tools/scripts/webapp-image-settings.test.mjs`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const read = (...path) => readFileSync(join(...path), 'utf8').replaceAll('\r\n', '\n');

const CONFIGURE = read('.scripts', 'configure.ts');
const ENV = read('.scripts', 'env.ts');
const DOCKERFILE = read('.deploy', 'webapp', 'Dockerfile');
const REPLACEMENTS = read('.deploy', 'webapp', 'replacements.sed');

const ENTRYPOINTS = ['entrypoint.prod.sh', 'entrypoint.compose.sh'];

/** The placeholders `configure.ts` writes into the bundles, without their `DOCKER_` prefix. */
const PLACEHOLDERS = [...new Set([...CONFIGURE.matchAll(/'DOCKER_([A-Z0-9_]+)'/g)].map(([, name]) => name))];

/** The variable each line of `replacements.sed` puts in the place of a placeholder. */
const RULES = new Map(
	[...REPLACEMENTS.matchAll(/^s([#|])DOCKER_([A-Z0-9_]+)\1\$([A-Z0-9_]+)\1g$/gm)].map(([, , name, variable]) => [
		name,
		variable
	])
);

/** The variables the image itself sets (`ENV` lines of its last stage). */
const IMAGE_DEFAULTS = Object.fromEntries(
	[...DOCKERFILE.slice(DOCKERFILE.lastIndexOf('\nFROM ')).matchAll(/^ENV ([A-Z0-9_]+)="?(.*?)"?$/gm)].map(
		([, name, value]) => [name, value]
	)
);

/** The default `env.ts` gives `name`: what a build without that variable compiles in. */
function buildDefault(name) {
	const [, value] = ENV.match(new RegExp(`^\\s*${name}: \\w+\\(\\{\\s*default: '?([^'\\s]*)'?\\s*\\}\\)`, 'm')) ?? [];
	assert.ok(value !== undefined, `env.ts has a default for ${name}`);
	return value;
}

/** The environment file `configure.ts` generates for the image, as the bundles hold it (JavaScript). */
function generatedForTheImage() {
	const [, template] = CONFIGURE.match(/\n\} else \{\n\tenvFileContent \+= `(.*?)`;\n\}\n/s) ?? [];
	assert.ok(template, 'configure.ts writes the settings of the image');
	const env = {
		DEFAULT_LATITUDE: buildDefault('DEFAULT_LATITUDE'),
		DEFAULT_LONGITUDE: buildDefault('DEFAULT_LONGITUDE')
	};
	const source = runInNewContext(`\`${template}\``, {
		env,
		isProd: true,
		safeAppVersion: '',
		safeAppCommit: '',
		publicSeedPassword: () => ''
	});
	return stripTypeScriptTypes(source).replace(/export const environment\s*=/, 'globalThis.environment =');
}

/** The coordinates of `container` as the entrypoint hands them to envsubst: all it does before that, run by sh. */
function coordinates(entrypoint, container, dir) {
	const [before, after] = read('.deploy', 'webapp', entrypoint).split('\nenvsubst < replacements.sed');
	assert.ok(after, `${entrypoint} substitutes the settings`);
	const script = join(dir, 'before.sh');
	writeFileSync(script, `${before}\nprintf '%s|%s' "$DEFAULT_LATITUDE" "$DEFAULT_LONGITUDE"\n`);
	const { DEFAULT_LATITUDE, DEFAULT_LONGITUDE } = container;
	const env = { ...process.env, DEFAULT_LATITUDE, DEFAULT_LONGITUDE };
	// The entrypoints trace themselves (`set -x`): that goes to stderr, which is kept off the report.
	const output = execFileSync('sh', [script], { env, encoding: 'utf8', stdio: 'pipe' });
	const [latitude, longitude] = output.split('|');
	return { DEFAULT_LATITUDE: latitude, DEFAULT_LONGITUDE: longitude };
}

/** The settings the app reads in a container started with `variables` on top of the image's own. */
function settings(variables = {}, entrypoint = ENTRYPOINTS[0]) {
	const container = { ...IMAGE_DEFAULTS, ...variables };
	const dir = mkdtempSync(join(tmpdir(), 'webapp-image-settings-'));
	try {
		Object.assign(container, coordinates(entrypoint, container, dir));
		// envsubst: each variable goes in as it is, and one that is not set leaves nothing.
		const values = REPLACEMENTS.replace(/\$([A-Z0-9_]+)/g, (_, name) => container[name] ?? '');
		writeFileSync(join(dir, 'values.sed'), values);
		writeFileSync(join(dir, 'bundle.js'), generatedForTheImage());
		execFileSync('sed', ['-i', '-f', join(dir, 'values.sed'), join(dir, 'bundle.js')]);
		const context = { navigator: { userAgent: 'test' } };
		runInNewContext(readFileSync(join(dir, 'bundle.js'), 'utf8'), context);
		return context.environment;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('every placeholder of the web app has a line in replacements.sed', () => {
	assert.ok(PLACEHOLDERS.length > 40, `only ${PLACEHOLDERS.length} placeholders found in configure.ts`);
	assert.deepEqual(
		PLACEHOLDERS.filter((name) => !RULES.has(name)),
		[]
	);
});

test('every line of replacements.sed puts in the variable its placeholder is named after', () => {
	assert.equal(RULES.size, REPLACEMENTS.trim().split('\n').length, 'a line this check cannot read');
	for (const [name, variable] of RULES) {
		// EVER_APP_LINKS is escaped by the entrypoints first (webapp-ever-app-links.test.mjs).
		assert.equal(variable, name === 'EVER_APP_LINKS' ? 'EVER_APP_LINKS_SED' : name);
	}
});

test('no placeholder is left in a container started without variables', () => {
	const left = Object.entries(settings()).filter(([, value]) => String(value).includes('DOCKER_'));
	assert.deepEqual(left, []);
});

test('a container started without variables keeps the defaults of the build', () => {
	const { COOKIE_DOMAIN, DEFAULT_LATITUDE, DEFAULT_LONGITUDE } = settings();
	assert.equal(COOKIE_DOMAIN, buildDefault('COOKIE_DOMAIN'));
	assert.equal(DEFAULT_LATITUDE, Number(buildDefault('DEFAULT_LATITUDE')));
	assert.equal(DEFAULT_LONGITUDE, Number(buildDefault('DEFAULT_LONGITUDE')));
});

for (const entrypoint of ENTRYPOINTS) {
	test(`${entrypoint}: the cookie domain and the map center are the ones the container was started with`, () => {
		const read = settings(
			{ COOKIE_DOMAIN: '.example.com', DEFAULT_LATITUDE: '-33.8688', DEFAULT_LONGITUDE: '0' },
			entrypoint
		);
		assert.equal(read.COOKIE_DOMAIN, '.example.com');
		assert.equal(read.DEFAULT_LATITUDE, -33.8688);
		assert.equal(read.DEFAULT_LONGITUDE, 0);
	});

	// `.env.docker` lists both with no value, and a map cannot be drawn around NaN. Quotes would end the JS string the
	// value lands in, and with it the bundle.
	test(`${entrypoint}: an empty or malformed coordinate keeps the map center of the build`, () => {
		for (const value of ['', ' ', 'east', '42,6459136', '4.2.6', `42 38'45.3"N`, 'a#b\\']) {
			const read = settings({ DEFAULT_LATITUDE: value, DEFAULT_LONGITUDE: value }, entrypoint);
			assert.equal(read.DEFAULT_LATITUDE, Number(buildDefault('DEFAULT_LATITUDE')), `latitude "${value}"`);
			assert.equal(read.DEFAULT_LONGITUDE, Number(buildDefault('DEFAULT_LONGITUDE')), `longitude "${value}"`);
		}
	});
}
