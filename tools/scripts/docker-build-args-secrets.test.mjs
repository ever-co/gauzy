/*
 * No image build passes a secret as a build argument.
 *
 * Docker stores build arguments in clear text with the metadata of a build, so anything passed that way can be read
 * back later. A secret goes in the `secrets:` input of docker/build-push-action, and the Dockerfile mounts it for the
 * one RUN that needs it.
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

/** The lines of every `<key>: |` block of a workflow, without their indentation. */
function blockLines(workflow, key) {
	const lines = [];
	let blockIndent = null;

	for (const line of workflow.split(/\r?\n/)) {
		const text = line.trim();
		const indent = line.length - line.trimStart().length;

		if (text === `${key}: |`) {
			blockIndent = indent;
			continue;
		}
		if (blockIndent === null || text === '') {
			continue;
		}
		if (indent <= blockIndent) {
			blockIndent = null;
			continue;
		}
		lines.push(text);
	}

	return lines;
}

/** One entry per image build: the workflow, its Dockerfiles and the names of the secrets it passes. */
function imageBuilds() {
	const builds = [];

	for (const name of readdirSync(WORKFLOWS)) {
		const workflow = readFileSync(join(WORKFLOWS, name), 'utf8');
		const dockerfiles = [...workflow.matchAll(/^\s*file: (\S*Dockerfile)\s*$/gm)].map((match) => match[1]);
		if (dockerfiles.length === 0) {
			continue;
		}
		const secretNames = blockLines(workflow, 'secrets').map((line) => line.split('=')[0]);
		builds.push({ name, workflow, dockerfiles, secretNames: [...new Set(secretNames)] });
	}

	return builds;
}

const builds = imageBuilds();

test('finds the image builds and their secrets', () => {
	const mcp = builds.find((build) => build.name === 'docker-build-publish-mcp-prod.yml');

	assert.deepEqual(mcp?.secretNames, ['VERDACCIO_TOKEN', 'NX_CLOUD_ACCESS_TOKEN']);
});

test('no workflow passes a secret as a build argument', () => {
	const leaks = [];
	for (const { name, workflow } of builds) {
		const secretArgs = blockLines(workflow, 'build-args').filter((line) => line.includes('secrets.'));
		leaks.push(...secretArgs.map((line) => `${name}: ${line}`));
	}

	assert.deepEqual(leaks, []);
});

test('no Dockerfile declares one of those secrets as ARG or ENV', () => {
	const declared = [];
	for (const { dockerfiles, secretNames } of builds) {
		for (const dockerfile of dockerfiles) {
			const content = readFileSync(join(ROOT, dockerfile), 'utf8');
			const names = secretNames.filter((name) => new RegExp(`^(ARG|ENV) ${name}\\b`, 'm').test(content));
			declared.push(...names.map((name) => `${dockerfile}: ${name}`));
		}
	}

	assert.deepEqual([...new Set(declared)], []);
});

test('every secret a workflow passes is mounted by its Dockerfile', () => {
	const unmounted = [];
	for (const { dockerfiles, secretNames } of builds) {
		for (const dockerfile of dockerfiles) {
			const content = readFileSync(join(ROOT, dockerfile), 'utf8');
			const names = secretNames.filter((name) => !content.includes(`--mount=type=secret,id=${name}`));
			unmounted.push(...names.map((name) => `${dockerfile}: ${name}`));
		}
	}

	assert.deepEqual([...new Set(unmounted)], []);
});
