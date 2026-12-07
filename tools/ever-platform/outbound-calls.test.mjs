// node --test tools/ever-platform/outbound-calls.test.mjs (after npm ci --prefix tools/egress-audit)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	check,
	DOCS,
	loadRows,
	normalised,
	notMade,
	readmeTable,
	renderDocs,
	REPO_ROOT,
	usedRows
} from './outbound-calls.mjs';

const CONFIG = JSON.parse(readFileSync(join(REPO_ROOT, 'tools/ever-platform/outbound-calls.config.json'), 'utf8'));
const contract = loadRows();

test('the docs page, the READMEs and the egress audit are in step with the pinned contract', () => {
	assert.deepEqual(check(contract), []);
});

test('a README row the module does not make, or a request outside its row, fails', () => {
	const problems = check(contract, {
		...CONFIG,
		readmes: { connect: 'tools/ever-platform/fixtures/outbound-bad/README.md' }
	});
	assert.ok(
		problems.some((p) => /lists rows 1, 3, 25, 4, 5,/.test(p)),
		problems.join('\n')
	);
	assert.ok(
		problems.some((p) => p.includes('row 5 does not name DELETE /v1/instances/me/tenant-links/{link}')),
		problems.join('\n')
	);
	assert.ok(
		problems.some((p) => /row 4 names POST \/v1\/instances\/token\/refresh/.test(p)),
		problems.join('\n')
	);
});

test('an edited row of the generated table fails; padding by a formatter does not', () => {
	const docs = readFileSync(DOCS, 'utf8');
	const rendered = renderDocs(docs, contract);
	assert.equal(normalised(rendered), normalised(docs));
	const edited = rendered.replace('| 17 | statistics |', '| 17 | statistics (edited) |');
	assert.notEqual(normalised(edited), normalised(rendered));
	assert.equal(normalised('| a   | b |\n| --- | --- |'), normalised('| a | b |\n| ----- | --- |'));
});

test('every Gauzy row of the contract is either made or listed as not made', () => {
	const made = usedRows(contract.rows).map((u) => u.row.row);
	const missing = notMade(contract.rows).map((n) => n.row.row);
	const gauzy = contract.rows
		.filter((r) => r.products.includes('gauzy') && r.phase <= CONFIG.phase)
		.map((r) => r.row);
	assert.deepEqual(
		[...made, ...missing].sort((a, b) => a - b),
		gauzy.sort((a, b) => a - b)
	);
	assert.deepEqual(readmeTable('| 5 | `POST /a`, `DELETE /b` | x |'), [
		{ row: 5, requests: ['POST /a', 'DELETE /b'] }
	]);
});

test('a row made only behind a switch that is off by default says so in the list of rows not made', () => {
	for (const [n, name] of [
		[27, 'EVER_CONNECT_USAGE_REPORTING_ENABLED'],
		[38, 'EVER_CONNECT_MEMBERSHIP_SYNC_ENABLED']
	]) {
		const listed = notMade(contract.rows).find((x) => x.row.row === n);
		assert.ok(listed, `row ${n} is listed as not made`);
		assert.match(listed.why, new RegExp(`${name}=true`));
		const without = { ...CONFIG, gauzy_rows: { ...CONFIG.gauzy_rows, [n]: undefined } };
		assert.equal(notMade(contract.rows, without).find((x) => x.row.row === n)?.why, 'not built in this release');
	}
});

test('a row the contract does not serve in version 1 says so; any other row not made is not built', () => {
	const row = (n, availability) => ({
		row: n,
		title: `row ${n}`,
		products: ['gauzy'],
		phase: 1,
		availability,
		endpoints: []
	});
	assert.deepEqual(
		notMade([row(90, 'not_in_v1'), row(91, 'v1')]).map((x) => x.why),
		['not served by version 1 of the Ever Platform API', 'not built in this release']
	);
});

test('an endpoint of a made row this release does not call is listed with why, and kept out of the README', () => {
	const docs = readFileSync(DOCS, 'utf8');
	assert.ok(docs.includes('| 5 | Tenant links: `PATCH /v1/instances/me/tenant-links/{link}` | not called:'));
	assert.ok(!/^\| 5 \| connection \|[^|]*PATCH/m.test(docs), 'row 5 of the table of calls does not name the PATCH');

	const rows5 = (notCalled) => ({ ...CONFIG, gauzy_rows: { ...CONFIG.gauzy_rows, 5: { not_called: notCalled } } });
	assert.ok(
		check(contract, rows5({})).includes(
			'packages/plugins/ever-connect/README.md: row 5 does not name PATCH /v1/instances/me/tenant-links/{link}, which the module calls'
		)
	);
	assert.ok(
		check(contract, rows5({ 'DELETE /v1/instances/me/tenant-links/{link}': 'x' })).includes(
			'packages/plugins/ever-connect/README.md: row 5 names DELETE /v1/instances/me/tenant-links/{link}, which the module does not call'
		)
	);
	assert.ok(
		check(contract, rows5({ 'PUT /v1/instances/me/tenant-links': 'x' })).includes(
			"tools/ever-platform/outbound-calls.config.json: row 5 lists PUT /v1/instances/me/tenant-links as not called, which is not one of its row's"
		)
	);
});
