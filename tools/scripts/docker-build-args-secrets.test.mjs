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

/** The names that a workflow sets from a secret in any `env:`. A name counts for every job and step of the file. */
function secretEnvNames(workflow) {
	const lines = activeLines(workflow);
	const isSetFromSecret = (line, index) => valuesAt(lines, index).some((value) => READS_A_SECRET.test(value));
	const entries = lines.filter((line, index) => /^\s*[A-Za-z_]\w*:/.test(line) && isSetFromSecret(line, index));

	return entries.map((line) => line.trim().split(':')[0]);
}

/** The build arguments of a workflow that carry a secret, directly or through an `env:` entry. */
function leakedBuildArgs(workflow) {
	const envNames = secretEnvNames(workflow);
	const readsEnv = (arg, name) => new RegExp(`\\benv(\\.${name}\\b|\\[\\s*'${name}'\\s*\\])`).test(arg);
	const readsSecretEnv = (arg) => envNames.some((name) => readsEnv(arg, name));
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
		const names = declaredNames(readFileSync(join(ROOT, dockerfile), 'utf8'));
		return secretNames.filter((secret) => names.includes(secret)).map((secret) => `${name}: ${secret}`);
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
			'      PUBLIC: text',
			'    steps:',
			'      - name: Build',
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
	assert.deepEqual(leakedBuildArgs(block('|', '${{ env.PUBLIC }}')), []);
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
