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

/** The lines that follow `start` and are indented deeper than `indent`, trimmed. */
function nestedLines(lines, start, indent) {
	const nested = [];

	for (const line of lines.slice(start + 1)) {
		const text = line.trim();
		if (text === '' || text.startsWith('#')) {
			continue;
		}
		if (indentOf(line) <= indent) {
			break;
		}
		nested.push(text);
	}

	return nested;
}

/** The values of one input of a step, whether it is written on one line or as a block. */
function inputValues(lines, key) {
	const start = lines.findIndex((line) => line.trim().startsWith(`${key}:`));
	if (start === -1) {
		return [];
	}

	const sameLine = lines[start]
		.trim()
		.slice(key.length + 1)
		.trim();
	const isBlock = sameLine === '' || /^[|>]/.test(sameLine);
	if (isBlock) {
		return nestedLines(lines, start, indentOf(lines[start]));
	}

	return [sameLine.replace(/^(['"])(.*)\1$/, '$2')];
}

/** The lines of the step that holds line `index`. */
function stepAround(lines, index) {
	const isStepStart = (line) => /^\s*- (name|uses|id|if|with|env):/.test(line);
	let start = index;
	while (!isStepStart(lines[start])) {
		start -= 1;
	}

	const stepIndent = indentOf(lines[start]);
	const length = lines.slice(start + 1).findIndex((line) => line.trim() !== '' && indentOf(line) <= stepIndent);
	const end = length === -1 ? lines.length : start + 1 + length;

	return lines.slice(start, end);
}

/** One entry per docker/build-push-action step of a workflow. */
function imageBuilds(workflow) {
	const lines = workflow.split(/\r?\n/);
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

/** The names of the `env:` entries of a workflow that are set from a secret. */
function secretEnvNames(workflow) {
	const entries = workflow.matchAll(/^\s*([A-Za-z_]\w*):(.*)$/gm);

	return [...entries].filter((entry) => READS_A_SECRET.test(entry[2])).map((entry) => entry[1]);
}

/** The build arguments of a workflow that carry a secret, directly or through an `env:` entry. */
function leakedBuildArgs(workflow) {
	const envNames = secretEnvNames(workflow);
	const readsSecretEnv = (arg) => envNames.some((name) => new RegExp(`\\benv\\.${name}\\b`).test(arg));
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

/** The id of every secret that a RUN instruction mounts. */
function mountedSecrets(dockerfile) {
	const runs = instructions(dockerfile).filter((line) => /^RUN\s/i.test(line));
	const mounts = runs.flatMap((line) => [...line.matchAll(/--mount=(\S+)/g)].map((match) => match[1].split(',')));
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
	assert.deepEqual(leakedBuildArgs(workflow(['          build-args: A=${{ secrets.TOKEN }}'])), [
		'A=${{ secrets.TOKEN }}'
	]);
	assert.deepEqual(leakedBuildArgs(block('|', '${{ github.ref_name }}')), []);
	assert.equal(imageBuilds(block('|', 'x'))[0].dockerfile, './Dockerfile');
});

test('reads every ARG and ENV form, and only active mounts with that exact id', () => {
	const dockerfile = [
		'  arg FIRST',
		'ENV CI=true SECOND=x \\',
		'    THIRD=y',
		'# RUN --mount=type=secret,id=COMMENTED yarn build',
		'RUN --mount=type=bind,source=a,target=b \\',
		'    --mount=type=secret,id=TOKEN_OLD,uid=1000 \\',
		'    yarn build'
	].join('\n');

	assert.deepEqual(declaredNames(dockerfile), ['FIRST', 'CI', 'SECOND', 'THIRD']);
	assert.deepEqual(mountedSecrets(dockerfile), ['TOKEN_OLD']);
});
