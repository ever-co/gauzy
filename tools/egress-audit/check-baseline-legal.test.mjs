// node --test tools/egress-audit/check-baseline-legal.test.mjs  (needs the harness: npm ci --prefix tools/egress-audit)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	CONTENT_DIR,
	covered,
	documentOf,
	hrefs,
	htmlOf,
	legalVerdict,
	main,
	PAGES,
	readDocument,
	REPO_ROOT
} from './check-baseline-legal.mjs';
import { approvedCovers, approvedLinks, inScope, loadApproved, routePaths } from './approved-links.mjs';
import { newLinks } from './check-baseline-rewalk.mjs';

const read = (path) => JSON.parse(readFileSync(join(REPO_ROOT, path), 'utf8'));
const PATH = 'tools/egress-audit/ui-baseline.json';
const BASE = { base_commit: '65c127cc62', entries: [] };

const entry = (route, url, attribute = 'href') => ({ route, attribute, url, reason: 'a test entry' });
const growth = (...added) => ({
	exit: 1,
	problems: [`${PATH} may only shrink; added since origin/develop:\n  ${added.map((e) => e.url).join('\n  ')}`]
});

/** A stand-in for the vendored documents: the DPIA links of @ever-co/legal 0.5.0, and the Terms'. */
const DOCUMENTS = {
	dpia: hrefs(
		'<a href="https://gauzy.co/dpa">DPA</a> <a href="https://gauzy.co/privacy">Privacy</a> ' +
			'<a href="https://gauzy.co/subprocessors">list</a> <a href="https://gauzy.co/security">Security</a>'
	),
	tos: hrefs('<a href="https://gauzy.co/tos">Terms</a>')
};
const hrefsOf = (document) => DOCUMENTS[document] ?? null;
const verdict = (added, harness = growth(...added)) =>
	legalVerdict({
		harness,
		current: { ...BASE, entries: [...BASE.entries, ...added] },
		base: BASE,
		path: PATH,
		hrefsOf
	});

const DPIA_LINKS = [
	'https://gauzy.co/dpa',
	'https://gauzy.co/privacy',
	'https://gauzy.co/security',
	'https://gauzy.co/subprocessors'
];

test('the DPIA links on both DPIA pages pass when the DPIA document writes them', () => {
	const added = ['/legal/dpia', '/pages/legal/dpia'].flatMap((route) => DPIA_LINKS.map((url) => entry(route, url)));
	assert.deepEqual(verdict(added), { exit: 0, problems: [], added: 8 });
});

test('every link the vendored DPIA writes is covered on both DPIA pages (the real files)', () => {
	const links = readDocument('dpia');
	assert.ok(links?.size > 0, `${CONTENT_DIR}/dpia.en.generated.ts`);
	for (const route of ['/legal/dpia', '/pages/legal/dpia'])
		for (const url of links) assert.equal(covered(entry(route, url), readDocument), true, `${route} ${url}`);
});

test('the DPIA links the baseline records are links the vendored DPIA writes (the real files)', () => {
	// Each of the four, on both DPIA pages, while the baseline keeps it: a re-sync that drops one from
	// the document drops its entries too (the baseline may shrink), and never leaves one unchecked.
	const recorded = read(PATH).entries.filter(
		(e) => /^\/(pages\/)?legal\/dpia$/.test(e.route) && DPIA_LINKS.includes(e.url)
	);
	for (const e of recorded) assert.equal(covered(e, readDocument), true, `${e.route} ${e.url}`);
	for (const url of DPIA_LINKS)
		if (recorded.some((e) => e.url === url)) assert.ok(readDocument('dpia').has(url), url);
});

test('every legal page the walk opens renders a vendored document, and every document of the map is vendored', () => {
	const legal = read('tools/egress-audit/ui-routes.json').routes.filter((r) =>
		/^\/(pages\/)?legal(\/|$)/.test(r.path)
	);
	assert.ok(legal.length >= 10, legal.map((r) => r.path).join(', '));
	for (const { path } of legal) assert.notEqual(documentOf(path), null, path);
	// A redirect of the legal area (/legal, /pages/legal, /legal/tos) renders the document of the page it lands on.
	for (const { path, redirect_to } of legal.filter((r) => r.redirect_to)) {
		const target = `${/^\/(?:pages\/)?legal/.exec(path)[0]}/${redirect_to}`;
		assert.equal(documentOf(path), documentOf(target), `${path} -> ${target}`);
	}
	for (const document of new Set(Object.values(PAGES)))
		assert.ok(readDocument(document)?.size > 0, `${CONTENT_DIR}/${document}.en.generated.ts`);
});

test('the links of a document are read as the browser leg records them', () => {
	assert.deepEqual(
		[
			...hrefs(
				'<p><a href="https://gauzy.co">x</a> <a id="l" href="https://gauzy.co/dpa#s2">y</a> ' +
					'<a href="https://gauzy.co/x?a=1&amp;b=2">z</a> <a href="#s2">in page</a> a &lt; b > c</p>'
			)
		],
		['https://gauzy.co/', 'https://gauzy.co/dpa', 'https://gauzy.co/x?a=&b=']
	);
	assert.deepEqual(
		[...hrefs('<p><a title="href=\'https://gauzy.co/extra\'">x</a> <a data-href="https://gauzy.co/b">b</a></p>')],
		[]
	);
	assert.deepEqual(
		[...hrefs('<a href="https://gauzy.co/dpa" href="https://gauzy.co/extra">x</a>')],
		['https://gauzy.co/dpa']
	);
	assert.deepEqual([...hrefs('<p>href="https://gauzy.co/e"</p> <div data-href="https://gauzy.co/a"></div>')], []);
	// Any & but &amp; depends on HTML's reference tables (&#x80; reads as U+20AC): that href excuses nothing.
	assert.deepEqual(
		[
			...hrefs(
				'<a href="https://gauzy.co/&#x80;">x</a> <a href="https://gauzy.co/x?a=1&b=2">y</a> ' +
					'<a href="https://gauzy.co/dpa">z</a>'
			)
		],
		['https://gauzy.co/dpa']
	);
});

test('markup the corpus does not render to makes the whole document unreadable, so it excuses nothing', () => {
	const link = '<a href="https://gauzy.co/dpa">a real link</a>';
	for (const markup of [
		// link-shaped text where the browser makes no link
		'<!-- <a href="https://gauzy.co/extra">x</a> -->',
		'<!-- <a href="https://gauzy.co/extra">x</a>',
		'<p title="<a href=\'https://gauzy.co/extra\'>x</a>">p</p>',
		'<p>text</p title="<a href=\'https://gauzy.co/extra\'>x</a>">',
		'<template><a href="https://gauzy.co/extra">x</a></template>',
		'<textarea></textarea-extra><a href="https://gauzy.co/extra"></textarea>',
		'<script>"</script-not><a href=\'https://gauzy.co/extra\'>"</script>',
		'<plaintext></plaintext><a href="https://gauzy.co/extra">',
		'<a-widget href="https://gauzy.co/extra"></a-widget>',
		'<area href="https://gauzy.co/extra">',
		'<link href="https://gauzy.co/extra">',
		// anything else outside the plain subset: case, quoting, a `>` or `<` in a value, a stray `<`
		'<A HREF="https://gauzy.co/extra">x</A>',
		"<a href='https://gauzy.co/extra'>x</a>",
		'<a title="a > b" href="https://gauzy.co/extra">x</a>',
		'<p>a < b</p>',
		// only HTML's ASCII whitespace separates a tag's name and attributes, not   or \v
		'<a href="https://gauzy.co/extra">x</a>',
		'<a\vhref="https://gauzy.co/extra">x</a>',
		'<a href="https://gauzy.co/extra" >x</a>'
	]) {
		assert.equal(hrefs(`<p>${link}</p>${markup}`), null, markup);
		assert.equal(
			covered(entry('/legal/dpia', 'https://gauzy.co/dpa'), () => hrefs(`${link}${markup}`)),
			false,
			markup
		);
	}
});

test('only the html a generated document renders counts, not its header comment or other fields', () => {
	const source = [
		'/** <a href="https://gauzy.co/comment">in the header</a> */',
		"export const X = { domain: 'gauzy.co', note: '<a href=\"https://gauzy.co/field\">x</a>',",
		'\thtml: `<p>See <a href="https://gauzy.co/dpa">the DPA</a>, \\`code\\` and \\${x}.</p>`',
		'};'
	].join('\n');
	assert.equal(htmlOf(source), '<p>See <a href="https://gauzy.co/dpa">the DPA</a>, `code` and ${x}.</p>');
	assert.deepEqual([...hrefs(htmlOf(source))], ['https://gauzy.co/dpa']);
	assert.equal(htmlOf('export const X = {};'), null);
});

test('the command line runs the pinned harness: no growth since HEAD passes, a base that is no commit is a usage error', () => {
	const lines = [];
	const io = { log: (s) => lines.push(s), err: (s) => lines.push(s) };
	assert.equal(main(['--base', 'HEAD'], io), 0, lines.join('\n'));
	assert.match(lines.join('\n'), /ok \(0 entries added/);
	assert.equal(main(['--base', 'no-such-ref-for-this-test'], io), 2);
	assert.equal(main([], io), 2);
});

test('a link the page does not write, another route, another attribute or another document fail', () => {
	for (const added of [
		// a link no vendored document writes, on a legal page
		entry('/legal/dpia', 'https://api.ever.co/connect'),
		// a link the DPIA writes, on a page that is not a legal page
		entry('/pages/settings/usage-statistics', 'https://gauzy.co/dpa'),
		// a link the DPIA writes, on another legal page whose document does not write it
		entry('/legal/terms', 'https://gauzy.co/dpa'),
		entry('/pages/legal', 'https://gauzy.co/dpa'),
		// a route the legal pages do not have
		entry('/legal/dpia/extra', 'https://gauzy.co/dpa'),
		entry('/legal/unknown', 'https://gauzy.co/dpa'),
		// any attribute but href
		entry('/legal/dpia', 'https://gauzy.co/dpa', 'src')
	]) {
		const { exit, problems } = verdict([added]);
		assert.equal(exit, 1, JSON.stringify(added));
		assert.ok(problems.join('\n').includes(`${added.route} ${added.attribute} ${added.url}`), problems.join('\n'));
	}
});

test('anything the harness reports besides growth stays a failure, even with covered entries', () => {
	const added = [entry('/legal/dpia', 'https://gauzy.co/dpa')];
	for (const problem of [
		'base_commit changed since origin/develop (65c127cc62 -> 0000000); it is fixed once the baseline exists',
		`${PATH} /additionalProperties must NOT have additional properties`,
		"base_commit 65c127cc62 is not a commit of this branch's history",
		`the baseline moved since origin/develop (${PATH} -> tools/egress-audit/other.json): a renamed or re-pointed baseline counts as growing it; keep the path`,
		`${PATH} is new since origin/develop: a baseline is adopted once, with --first-version in the change that adds it (a renamed baseline is new too)`
	]) {
		const harness = { exit: 1, problems: [...growth(...added).problems, problem] };
		assert.equal(verdict(added, harness).exit, 1, problem);
		assert.equal(verdict(added, { exit: 1, problems: [problem] }).exit, 1, problem);
	}
	assert.equal(verdict(added, { exit: 2, problems: ['the base x is not a commit of this repository'] }).exit, 2);
	assert.deepEqual(verdict([], { exit: 0, problems: [] }), { exit: 0, problems: [], added: 0 });
});

// The owner-approved exception (approved-links.mjs, ui-baseline-approved.json), which both
// check-baseline-legal.mjs and check-baseline-rewalk.mjs apply to the entries a change adds.

/** A stand-in approved list: one link on named routes, one under a route prefix. */
const APPROVED = approvedLinks({
	links: [
		{
			attribute: 'href',
			url: 'https://gauzy.co/downloads',
			routes: ['/downloads'],
			approved: 'owner decision (test)',
			reason: 'a test link'
		},
		{
			attribute: 'href',
			url: 'https://docs.gauzy.co/',
			route_prefix: '/pages',
			approved: 'owner decision (test)',
			reason: 'a test link'
		}
	]
});
const ROUTES = routePaths({
	routes: [
		'/',
		'/downloads',
		'/pages',
		'/pages/accounting',
		'/pages/accounting/expense-recurring',
		'/pages-extra',
		'/auth/login'
	].map((path) => ({ path }))
});
const isApproved = (e) => approvedCovers(e, APPROVED, ROUTES);
const approvedVerdict = (added) =>
	legalVerdict({
		harness: growth(...added),
		current: { ...BASE, entries: [...BASE.entries, ...added] },
		base: BASE,
		path: PATH,
		hrefsOf,
		isApproved
	});

test('an owner-approved link passes on the routes it names, and under its prefix', () => {
	const added = [
		entry('/downloads', 'https://gauzy.co/downloads'),
		entry('/pages', 'https://docs.gauzy.co/'),
		entry('/pages/accounting', 'https://docs.gauzy.co/'),
		entry('/pages/accounting/expense-recurring', 'https://docs.gauzy.co/')
	];
	assert.deepEqual(approvedVerdict(added), { exit: 0, problems: [], added: 4 });
	// Without the approved list the same entries fail, as before.
	assert.equal(verdict(added).exit, 1);
});

test('an owner-approved link excuses nothing off its routes, for another URL or another attribute', () => {
	for (const added of [
		// a named route only
		entry('/pages/accounting', 'https://gauzy.co/downloads'),
		// a prefix is a path segment, not a string prefix
		entry('/pages-extra', 'https://docs.gauzy.co/'),
		// outside the prefix
		entry('/auth/login', 'https://docs.gauzy.co/'),
		entry('/', 'https://docs.gauzy.co/'),
		// a route the route list does not have
		entry('/pages/unknown', 'https://docs.gauzy.co/'),
		// another URL on an approved route, including a deeper path of the same host
		entry('/downloads', 'https://gauzy.co/'),
		entry('/pages/accounting', 'https://docs.gauzy.co/reference/faq'),
		// another attribute
		entry('/downloads', 'https://gauzy.co/downloads', 'src')
	]) {
		const { exit, problems } = approvedVerdict([added]);
		assert.equal(exit, 1, JSON.stringify(added));
		assert.ok(problems.join('\n').includes(`${added.route} ${added.attribute} ${added.url}`), problems.join('\n'));
	}
});

test('the rewalk check accepts the same owner-approved entries and nothing more', () => {
	const base = {
		base_commit: '65c127cc62',
		entries: [entry('/downloads', 'https://gauzy.co/'), entry('/pages/accounting', 'https://gauzy.co/')]
	};
	const approved = [
		entry('/downloads', 'https://gauzy.co/downloads'),
		entry('/pages/accounting', 'https://docs.gauzy.co/')
	];
	const refused = entry('/pages/accounting', 'https://gauzy.co/downloads');
	const current = { ...base, entries: [...base.entries, ...approved, refused] };
	assert.deepEqual(newLinks(current, base, isApproved), { added: 3, unknown: [refused] });
	// Without the approved list, a route walked before still gains no link.
	assert.equal(newLinks(current, base).unknown.length, 3);
});

test('the rewalk check accepts the links the vendored legal document writes, on its legal pages only', () => {
	const versions = 'https://ever.co/tos/versions';
	const documents = { tos: hrefs(`<a href="${versions}">Earlier versions</a>`) };
	const base = { base_commit: '65c127cc62', entries: [entry('/legal/terms', 'https://gauzy.co/')] };
	const written = [entry('/legal/terms', versions), entry('/legal/tos', versions)];
	const refused = [
		entry('/legal/privacy', versions),
		entry('/pages/accounting', versions),
		entry('/legal/terms', versions, 'src'),
		entry('/legal/terms', 'https://ever.co/other')
	];
	const current = { ...base, entries: [...base.entries, ...written, ...refused] };
	const none = () => false;
	assert.deepEqual(
		newLinks(current, base, none, (d) => documents[d] ?? null),
		{ added: 6, unknown: refused }
	);
	// Without the documents, none of them passes.
	assert.equal(newLinks(current, base).unknown.length, 6);
});

test('a malformed approved list excuses nothing: it fails to load', () => {
	const link = {
		attribute: 'href',
		url: 'https://gauzy.co/downloads',
		routes: ['/downloads'],
		approved: 'owner',
		reason: 'r'
	};
	assert.doesNotThrow(() => approvedLinks({ links: [link] }));
	for (const bad of [
		{ ...link, approved: '' },
		{ ...link, approved: undefined },
		{ ...link, reason: ' ' },
		{ ...link, attribute: undefined },
		{ ...link, url: 'http://gauzy.co/downloads' },
		{ ...link, url: 'https://gauzy.co' },
		{ ...link, url: '/downloads' },
		{ ...link, routes: [] },
		{ ...link, routes: '/downloads' },
		{ ...link, route_prefix: '/pages' },
		{ ...link, routes: undefined },
		{ ...link, routes: undefined, route_prefix: '/' },
		{ ...link, routes: undefined, route_prefix: 'pages' },
		{ ...link, sources: [] },
		{ ...link, sources: 'notice.ts' },
		{ ...link, sources: [''] }
	])
		assert.throws(() => approvedLinks({ links: [bad] }), undefined, JSON.stringify(bad));
	assert.throws(() => approvedLinks({}));
});

test('the real approved list loads and names routes of the route list; an approval permits an entry, it never requires one', () => {
	const links = approvedLinks(read('tools/egress-audit/ui-baseline-approved.json'));
	const routes = routePaths(read('tools/egress-audit/ui-routes.json'));
	assert.ok(links.length > 0);
	for (const link of links) {
		for (const route of link.routes ?? [])
			assert.ok(routes.has(route), `${link.url} names ${route}, which the route list does not have`);
		if (link.route_prefix)
			assert.ok(
				[...routes].some((r) => inScope(link, r)),
				link.route_prefix
			);
	}
	// The entries the baseline holds for an approved link on its routes are the ones the list covers;
	// a route in scope without such an entry, or an approval no entry uses, is no failure.
	const covers = loadApproved();
	const baseline = read(PATH);
	for (const e of baseline.entries)
		if (links.some((link) => link.attribute === e.attribute && link.url === e.url && inScope(link, e.route)))
			assert.equal(covers(e), true, `${e.route} ${e.url}`);
});

test('a route list without a list of routes fails to load', () => {
	for (const bad of [{}, { routes: {} }, { routes: '/pages' }, null])
		assert.throws(() => routePaths(bad), undefined, JSON.stringify(bad));
	assert.deepEqual([...routePaths({ routes: [{ path: '/pages' }, {}, null] })], ['/pages']);
});
