/*
 * No image build passes a secret as a build argument.
 *
 * Docker stores build arguments in clear text with the metadata of a build, so anything passed that way can be read
 * back later. A secret goes in the `secrets:` input of docker/build-push-action, and the Dockerfile mounts it for the
 * one RUN that needs it.
 *
 * The files are read without a YAML library because the gates in static-checks.yml run without `yarn install`.
 *
 * Run from anywhere: node --test tools/scripts/docker-build-args-secrets.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKFLOWS = join(ROOT, '.github', 'workflows');

const BUILD_ACTION = /^(- )?uses: ['"]?docker\/build-push-action@/;
const READS_A_SECRET = /\$\{\{[^}]*\bsecrets\b/;

function indentOf(line) {
	return line.length - line.trimStart().length;
}

/** The lines of a workflow that carry content. YAML allows blank and comment lines at any indentation. */
function activeLines(workflow) {
	return workflow.split(/\r?\n/).filter((line) => !/^\s*(#|$)/.test(line));
}

/** The lines that follow line `start` and are indented deeper than it. */
function nestedLines(lines, start) {
	const indent = indentOf(lines[start]);
	const nested = [];

	for (const line of lines.slice(start + 1)) {
		if (indentOf(line) <= indent) {
			break;
		}
		nested.push(line);
	}

	return nested;
}

function unquoted(value) {
	return value.replace(/^(['"])(.*)\1$/, '$2');
}

/** The values of the key on line `start`, whether they are written on that line or as a block below it. */
function valuesAt(lines, start) {
	const sameLine = lines[start].slice(lines[start].indexOf(':') + 1).trim();
	const isBlock = sameLine === '' || /^[|>]/.test(sameLine);
	if (isBlock) {
		return nestedLines(lines, start).map((line) => unquoted(line.trim()));
	}

	return [unquoted(sameLine)];
}

/** The values of one input of a step. */
function inputValues(step, key) {
	const start = step.findIndex((line) => line.trim().startsWith(`${key}:`));
	if (start === -1) {
		return [];
	}

	return valuesAt(step, start);
}

/** The lines of the step whose `uses` key is on line `index`. */
function stepAround(lines, index) {
	const keyColumn = lines[index].indexOf('uses:');
	const isStepStart = (line) => line.trim().startsWith('- ') && indentOf(line) < keyColumn;
	const start = lines.slice(0, index + 1).findLastIndex(isStepStart);

	return [lines[start], ...nestedLines(lines, start)];
}

/** One entry per docker/build-push-action step of a workflow. */
function imageBuilds(workflow) {
	const lines = activeLines(workflow);
	const builds = [];

	lines.forEach((line, index) => {
		if (!BUILD_ACTION.test(line.trim())) {
			return;
		}
		const step = stepAround(lines, index);
		builds.push({
			dockerfile: inputValues(step, 'file')[0],
			buildArgs: inputValues(step, 'build-args'),
			secretNames: inputValues(step, 'secrets').map((secret) => secret.split('=')[0])
		});
	});

	return builds;
}

/** The start of a text up to the next entry, for a `{ }` map with several entries on one line. */
function untilNextEntry(text) {
	return /^(?:"[^"]*"|'[^']*'|(?!,\s*['"]?\w+['"]?\s*:\s)[^])*/.exec(text)[0];
}

/**
 * Whether a workflow sets the environment variable `name` from a secret in any job or step. Its value is the rest of
 * the line and every deeper line below it. After a bare key it can also be the next line, which a `{ }` map does not
 * have to indent.
 */
function isSetFromSecret(workflow, name) {
	const lines = activeLines(workflow);
	const key = new RegExp(`\\b${name}['"]?\\s*:`);

	return lines.some((line, index) => {
		const match = key.exec(line);
		if (!match) {
			return false;
		}
		const sameLine = untilNextEntry(line.slice(match.index + match[0].length));
		const value = [sameLine, ...nestedLines(lines, index)];
		if (sameLine.trim() === '') {
			value.push(lines[index + 1]);
		}
		return READS_A_SECRET.test(value.join('\n'));
	});
}

/** The build arguments of a workflow that carry a secret, directly or through an environment variable. */
function leakedBuildArgs(workflow) {
	const envNames = (arg) => [...arg.matchAll(/\benv(?:\.|\[\s*')(\w+)/g)].map((match) => match[1]);
	const readsSecretEnv = (arg) => envNames(arg).some((name) => isSetFromSecret(workflow, name));
	const buildArgs = imageBuilds(workflow).flatMap((build) => build.buildArgs);

	return buildArgs.filter((arg) => READS_A_SECRET.test(arg) || readsSecretEnv(arg));
}

/** The active instructions of a Dockerfile, one per entry, with continued lines joined. */
function instructions(dockerfile) {
	const active = dockerfile.split(/\r?\n/).filter((line) => !line.trim().startsWith('#'));

	return active
		.join('\n')
		.replace(/\\\s*\n/g, ' ')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '');
}

/** Every name that an ARG or ENV instruction declares. */
function declaredNames(dockerfile) {
	const declarations = instructions(dockerfile).filter((line) => /^(ARG|ENV)\s/i.test(line));

	return declarations.flatMap((line) => {
		const [, ...words] = line.split(/\s+/);
		return words.map((word) => word.split('=')[0]);
	});
}

/** The id of every secret that a RUN instruction mounts. Its options come before the command it runs. */
function mountedSecrets(dockerfile) {
	const runs = instructions(dockerfile).filter((line) => /^RUN\s/i.test(line));
	const runOptions = runs.map((line) => /^RUN\s+((?:--\S+\s+)*)/i.exec(line)[1]);
	const mounts = runOptions.flatMap((text) =>
		[...text.matchAll(/--mount=(\S+)/g)].map((match) => match[1].split(','))
	);
	const secretMounts = mounts.filter((options) => options.includes('type=secret'));

	return secretMounts.map((options) => options.find((option) => option.startsWith('id='))?.slice('id='.length));
}

/** The secrets that a Dockerfile declares as ARG or ENV, among those its build passes and those it mounts itself. */
function declaredSecrets(dockerfile, passedSecrets) {
	const secrets = new Set([...passedSecrets, ...mountedSecrets(dockerfile)]);

	return declaredNames(dockerfile).filter((name) => secrets.has(name));
}

const workflows = readdirSync(WORKFLOWS).map((name) => ({
	name,
	content: readFileSync(join(WORKFLOWS, name), 'utf8')
}));
const builds = workflows.flatMap(({ name, content }) => imageBuilds(content).map((build) => ({ name, ...build })));

test('reads every image build of the workflows', () => {
	const mentions = workflows.flatMap(({ content }) => content.match(/uses: ['"]?docker\/build-push-action@/g) ?? []);
	const withoutDockerfile = builds.filter((build) => !build.dockerfile).map((build) => build.name);

	assert.ok(builds.length > 0);
	assert.equal(builds.length, mentions.length);
	assert.deepEqual(withoutDockerfile, []);
});

test('no workflow passes a secret as a build argument', () => {
	const leaks = workflows.flatMap(({ name, content }) => leakedBuildArgs(content).map((arg) => `${name}: ${arg}`));

	assert.deepEqual(leaks, []);
});

test('no Dockerfile declares a secret of its build as ARG or ENV', () => {
	const declared = builds.flatMap(({ name, dockerfile, secretNames }) => {
		return declaredSecrets(readFileSync(join(ROOT, dockerfile), 'utf8'), secretNames).map(
			(secret) => `${name}: ${secret}`
		);
	});

	assert.deepEqual(declared, []);
});

test('every secret of a build is mounted by its Dockerfile', () => {
	const unmounted = builds.flatMap(({ name, dockerfile, secretNames }) => {
		const mounted = mountedSecrets(readFileSync(join(ROOT, dockerfile), 'utf8'));
		return secretNames.filter((secret) => !mounted.includes(secret)).map((secret) => `${name}: ${secret}`);
	});

	assert.deepEqual(unmounted, []);
});

test('finds a secret build argument in every form a workflow can write it', () => {
	const workflow = (buildArgs) =>
		[
			'    env:',
			'      FROM_ENV: ${{ secrets.TOKEN }}',
			'      FROM_BLOCK: |-',
			'        ${{ secrets.TOKEN }}',
			'      FROM_SPLIT: ${{',
			'        secrets.TOKEN }}',
			"      'FROM_QUOTED': https://x:${{ secrets.TOKEN }}@example.com",
			'      FROM_HEADER: "Bearer: ${{ secrets.TOKEN }}"',
			'      FROM_HEADER_BLOCK: |',
			'        Accept: text',
			'        Authorization: ${{ secrets.TOKEN }}',
			'      PUBLIC: text',
			'      LAST: ${{ secrets.TOKEN }}',
			'    steps:',
			'      - name: Build',
			'        env: { PUBLIC_FIRST: text, FROM_MAP: "Bearer: ${{ secrets.TOKEN }}", PUBLIC_LAST: text }',
			'        uses: docker/build-push-action@v7',
			'        with:',
			'          file: "./Dockerfile"',
			...buildArgs,
			'          secrets: |',
			'            OTHER=${{ secrets.OTHER }}'
		].join('\n');
	const block = (style, value) =>
		workflow([`          build-args: ${style}`, '            MODE=production', `            A=${value}`]);

	assert.deepEqual(leakedBuildArgs(block('|', '${{ secrets.TOKEN }}')), ['A=${{ secrets.TOKEN }}']);
	assert.deepEqual(leakedBuildArgs(block('|-', '${{ secrets.TOKEN }}')), ['A=${{ secrets.TOKEN }}']);
	assert.deepEqual(leakedBuildArgs(block('|', "${{ secrets['TOKEN'] }}")), ["A=${{ secrets['TOKEN'] }}"]);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_ENV }}')), ['A=${{ env.FROM_ENV }}']);
	assert.deepEqual(leakedBuildArgs(block('|', "${{ env['FROM_ENV'] }}")), ["A=${{ env['FROM_ENV'] }}"]);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_BLOCK }}')), ['A=${{ env.FROM_BLOCK }}']);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_SPLIT }}')), ['A=${{ env.FROM_SPLIT }}']);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_QUOTED }}')), ['A=${{ env.FROM_QUOTED }}']);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_MAP }}')), ['A=${{ env.FROM_MAP }}']);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_HEADER }}')), ['A=${{ env.FROM_HEADER }}']);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.FROM_HEADER_BLOCK }}')), ['A=${{ env.FROM_HEADER_BLOCK }}']);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.PUBLIC }}')), []);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.PUBLIC_FIRST }}')), []);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.PUBLIC_LAST }}')), []);
	assert.deepEqual(leakedBuildArgs(workflow(['          build-args: A=${{ secrets.TOKEN }}'])), [
		'A=${{ secrets.TOKEN }}'
	]);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ github.ref_name }}')), []);
	assert.equal(imageBuilds(block('|', 'x'))[0].dockerfile, './Dockerfile');
});

test('refuses a name that holds a secret anywhere in the workflow, even where a step gives it a public value', () => {
	const workflow = [
		'    env:',
		'      TOKEN: ${{ secrets.TOKEN }}',
		'    steps:',
		'      - uses: docker/build-push-action@v7',
		'        env:',
		'          TOKEN: public',
		'        with:',
		'          build-args: A=${{ env.TOKEN }}'
	].join('\n');

	assert.deepEqual(leakedBuildArgs(workflow), ['A=${{ env.TOKEN }}']);
});

test('finds a secret in a map that spans several lines, whether its value is indented or not', () => {
	const workflow = (value) =>
		[
			'    env: {',
			'      TOKEN:',
			value,
			'    }',
			'    steps:',
			'      - uses: docker/build-push-action@v7',
			'        with:',
			'          build-args: A=${{ env.TOKEN }}'
		].join('\n');

	assert.deepEqual(leakedBuildArgs(workflow('      "${{ secrets.TOKEN }}"')), ['A=${{ env.TOKEN }}']);
	assert.deepEqual(leakedBuildArgs(workflow('        "${{ secrets.TOKEN }}"')), ['A=${{ env.TOKEN }}']);
	assert.deepEqual(leakedBuildArgs(workflow('      text')), []);
});

test('reads a build step whatever its first key, with comments and quoted entries inside', () => {
	const workflow = [
		'    steps:',
		'      - name: Checkout',
		'        uses: actions/checkout@v5',
		'      - continue-on-error: true',
		'        uses: docker/build-push-action@v7',
		'        with:',
		'          file: ./Dockerfile',
		'      # A comment at the indentation of the steps.',
		'          build-args: |',
		'            A=${{ secrets.TOKEN }}',
		'          secrets: |',
		'            "OTHER=${{ secrets.OTHER }}"',
		'      - name: Next',
		'        with:',
		'          file: ./Another'
	].join('\n');

	assert.deepEqual(imageBuilds(workflow), [
		{ dockerfile: './Dockerfile', buildArgs: ['A=${{ secrets.TOKEN }}'], secretNames: ['OTHER'] }
	]);
});

test('reads every ARG and ENV form, and only active mounts with that exact id', () => {
	const dockerfile = [
		'  arg FIRST',
		'ENV CI=true SECOND=x \\',
		'    THIRD=y',
		'# RUN --mount=type=secret,id=COMMENTED yarn build',
		'RUN --mount=type=bind,source=a,target=b \\',
		'    --mount=type=secret,id=TOKEN_OLD,uid=1000 \\',
		'    yarn build',
		'RUN true # --mount=type=secret,id=IN_A_SHELL_COMMENT'
	].join('\n');

	assert.deepEqual(declaredNames(dockerfile), ['FIRST', 'CI', 'SECOND', 'THIRD']);
	assert.deepEqual(mountedSecrets(dockerfile), ['TOKEN_OLD']);
});

test('finds a declared secret even when the workflow no longer passes it', () => {
	const dockerfile = ['ARG TOKEN', 'ARG MODE', 'RUN --mount=type=secret,id=TOKEN yarn build'].join('\n');

	assert.deepEqual(declaredSecrets(dockerfile, []), ['TOKEN']);
	assert.deepEqual(declaredSecrets(dockerfile, ['MODE']), ['TOKEN', 'MODE']);
});
