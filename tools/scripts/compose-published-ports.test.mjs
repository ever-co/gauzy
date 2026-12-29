/*
 * The compose stacks publish databases and their consoles on this computer only.
 *
 * Docker publishes a port written as `5432:5432` on every network interface, past the host's own firewall rules on
 * Linux. PostgreSQL and OpenSearch start with a default password here, and the other services below ask for none.
 *
 * The files are read without a YAML library because the gates in static-checks.yml run without `yarn install`.
 *
 * Run from anywhere: node --test tools/scripts/compose-published-ports.test.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCAL_BY_DEFAULT = '${GAUZY_INFRA_HOST:-127.0.0.1}:';

/** The ports people and browsers use. Every other published port has to be local by default. */
const PUBLIC_PORTS = {
	api: ['3000'],
	webapp: ['4200'],
	caddy: ['80', '443'],
	// The browser sends its events to the collector, and reads stored files from the object storage
	jitsu: ['8000'],
	minio: ['9000']
};

/** Every `ports:` entry of a compose file, with the service it belongs to. */
function publishedPorts(compose) {
	const published = [];
	let service = null;
	let isInPorts = false;

	for (const line of compose.split(/\r?\n/)) {
		if (/^\s*(#|$)/.test(line)) {
			continue;
		}
		const serviceName = /^ {2}([\w-]+):/.exec(line);
		if (serviceName) {
			service = serviceName[1];
		}
		const entry = /^\s+- (?:'([^']+)'|"([^"]+)"|(\S+))/.exec(line);
		if (isInPorts && entry) {
			published.push({ service, port: entry[1] ?? entry[2] ?? entry[3] });
			continue;
		}
		isInPorts = /^\s+ports:\s*$/.test(line);
	}

	return published;
}

function isPublic({ service, port }) {
	const containerPort = port.replace(/\/udp$/, '').replace(/^.*:-(\d+)\}$/, '$1').replace(/^.*:/, '');
	return (PUBLIC_PORTS[service] ?? []).includes(containerPort);
}

const files = readdirSync(ROOT).filter((name) => /^docker-compose.*\.yml$/.test(name));

test('reads the ports of a compose file', () => {
	const compose = "services:\n  db:\n    ports:\n      # note\n      - '1:2' # note\n      - 3:3\n    links:\n      - db\n";

	assert.deepEqual(publishedPorts(compose), [
		{ service: 'db', port: '1:2' },
		{ service: 'db', port: '3:3' }
	]);
});

test('finds the database of the demo and of the full stack', () => {
	for (const name of ['docker-compose.demo.yml', 'docker-compose.infra.yml']) {
		const services = publishedPorts(readFileSync(join(ROOT, name), 'utf8')).map(({ service }) => service);
		assert.ok(services.includes('db'), name);
	}
});

for (const name of files) {
	test(`${name}: only the app's own ports are open to other computers by default`, () => {
		const open = publishedPorts(readFileSync(join(ROOT, name), 'utf8'))
			.filter((published) => !isPublic(published))
			.filter(({ port }) => !port.startsWith(LOCAL_BY_DEFAULT))
			.map(({ service, port }) => `${service} ${port}`);

		assert.deepEqual(open, []);
	});
}
