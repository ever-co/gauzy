/** Isolated browser smoke test. All requests are intercepted. No server, grant or account is needed. */
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require('@playwright/test');

async function run() {
	const code = await esbuild.build({
		stdin: {
			contents: `
import {createRoot} from 'react-dom/client';
import {CompanyConsultation} from '../src/lib/components/CompanyConsultation';
const listeners=new Set();
const stream={subscribe(fn){listeners.add(fn);return{unsubscribe(){listeners.delete(fn)}}}};
const state={tenantId:'tenant1',organizationId:'orgA',userId:'member',selectedOrganization$:stream,user$:stream};
window.change=(organizationId,userId)=>{Object.assign(state,{organizationId,userId});for(const notify of listeners)notify()};
const headers=()=>({'X-Local':state.userId,'Organization-Id':state.organizationId,'Tenant-Id':state.tenantId});
const root=createRoot(document.getElementById('root'));
window.render=(on,conversationId='11111111-1111-4111-8111-111111111111')=>root.render(<main style={{width:'100%',maxWidth:420,padding:12,boxSizing:'border-box',fontFamily:'Arial',color:'#293241',fontSize:14}}>
	<div style={{padding:16}}>Ever SI</div>
	{on && <CompanyConsultation store={state} headers={headers} baseUrl="https://gauzy.test" conversationId={conversationId} t={(_,label)=>label}/>}
	<div style={{margin:12,border:'1px solid #dfe3e9',borderRadius:12,padding:18}}>Type a message…</div>
</main>);
window.render(false);
`,
			resolveDir: __dirname,
			loader: 'tsx'
		},
		bundle: true,
		jsx: 'automatic',
		write: false,
		nodePaths: require.resolve.paths('react')
	});
	const browser = await chromium.launch({
		executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
		headless: true
	});
	try {
		const p = await browser.newPage({ viewport: { width: 400, height: 440 } });
		p.setDefaultTimeout(5000);
		const calls = [],
			errors = [];
		let conflict = true;
		let removed = false;
		p.on('pageerror', (err) => errors.push(err.message));
		await p.route('**/*', async (route) => {
			const req = route.request();
			const url = new URL(req.url());
			if (url.origin !== 'https://gauzy.test') return route.abort();
			if (url.pathname === '/')
				return route.fulfill({
					contentType: 'text/html',
					body: '<body style="margin:0"><div id="root"></div></body>'
				});
			calls.push(req);
			const admin = req.headers()['x-local'] === 'admin';
			const profile = url.pathname.endsWith('/profiles');
			const title = url.pathname.endsWith('/title');
			const docs = url.pathname.endsWith('/document-title');
			if (profile || title || docs) {
				if (!admin || url.searchParams.get('organizationId') !== 'orgA') return route.fulfill({ status: 403 });
				if (profile) {
					if (req.method() === 'PUT' && conflict) {
						conflict = false;
						return route.fulfill({ status: 409 });
					}
					return route.fulfill({
						json: {
							revision: 1,
							policy: 'a'.repeat(64),
							available: ['company-guide'],
							enabled: true,
							profiles: [],
							...req.postDataJSON()
						}
					});
				}
				if (docs) {
					return route.fulfill({
						json:
							req.method() === 'POST'
								? { accepted: true }
								: { approval: 'docs-preview', roles: ['docs-reviewers'], title: 'Time tracking policy' }
					});
				}
				if (req.method() === 'POST') {
					removed = true;
					return route.fulfill({ json: { accepted: true } });
				}
				return route.fulfill({
					json: {
						approval: removed ? 'withdrawal' : 'preview',
						roles: ['editor'],
						title: removed ? null : 'Public guide'
					}
				});
			}
			if (req.method() === 'POST') {
				const { requestId, question } = req.postDataJSON();
				const part = {
					type: 'data-consultation',
					id: requestId,
					transient: true,
					data: {
						answer: 'The approved catalog says amber.',
						evidence: [{ source: 'Catalog', recordId: 'item-42', observedAt: 1736899200 }]
					}
				};
				return route.fulfill({
					contentType: 'text/event-stream; charset=utf-8',
					body: 'data: ' + JSON.stringify(part) + '\n\n' + (question === 'Fail' ? '' : 'data: [DONE]\n\n')
				});
			}
			return route.fulfill({
				json: {
					available: url.searchParams.get('organizationId') === 'orgA',
					profiles: admin,
					evidence: admin,
					documents: admin
				}
			});
		});
		const capture = async (name) => {
			if (process.env.SCREENSHOT_DIR)
				await p.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, name + '.png'), fullPage: true });
		};
		const button = (name) => p.getByRole('button', { name, exact: true });
		await p.goto('https://gauzy.test/');
		await p.addScriptTag({ content: code.outputFiles[0].text });
		await p.getByText('Type a message…').waitFor();
		await capture('before');
		assert.equal(calls.length, 0);
		await p.evaluate(() => window.render(true));
		await button('Ask Company SI').press('Enter');
		assert.equal(await button('Company profiles').count(), 0);
		assert.equal(await button('Review Docs title').count(), 0);
		await p.getByRole('textbox').fill('Which color?');
		await button('Ask Company SI').click();
		await p.getByText('item-42').waitFor();
		assert.equal(calls.length, 2);
		assert.equal(
			calls[1].url(),
			'https://gauzy.test/api/ai-chat/conversations/11111111-1111-4111-8111-111111111111/consultations?organizationId=orgA'
		);
		assert.equal(calls[1].headers()['organization-id'], 'orgA');
		assert.equal(calls[1].headers()['tenant-id'], 'tenant1');
		assert.deepEqual(Object.keys(calls[1].postDataJSON()).sort(), ['question', 'requestId']);
		await capture('after');
		await p.setViewportSize({ width: 320, height: 460 });
		await capture('narrow');
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320);
		await p.evaluate(() => window.render(true, '22222222-2222-4222-8222-222222222222'));
		await p.getByText('item-42').waitFor({ state: 'hidden' });
		await button('Ask Company SI').click();
		await p.getByRole('textbox').fill('Fail');
		await button('Ask Company SI').click();
		await p.getByText('Company SI is unavailable').waitFor();
		assert.equal(await p.getByText('item-42').count(), 0);
		assert.equal(calls.length, 4);
		assert.equal(
			calls.at(-1).url(),
			'https://gauzy.test/api/ai-chat/conversations/22222222-2222-4222-8222-222222222222/consultations?organizationId=orgA'
		);
		await p.evaluate(() => window.change('orgA', 'admin'));
		await p.getByText('Company SI is unavailable').waitFor({ state: 'hidden' });
		await button('Ask Company SI').click();
		await button('Company profiles').waitFor();
		assert.equal(calls.length, 5);
		await button('Company profiles').click();
		await p.getByLabel('company-guide').check();
		await button('Save profiles').click();
		await p.getByText('Settings changed. Review again.').waitFor();
		assert.equal(await p.getByLabel('company-guide').count(), 0);
		await button('Company profiles').click();
		await p.getByLabel('company-guide').check();
		await button('Save profiles').click();
		await p.getByText('Saved').waitFor();
		assert.deepEqual(calls.at(-1).postDataJSON(), {
			revision: 1,
			policy: 'a'.repeat(64),
			enabled: true,
			profiles: ['company-guide']
		});
		await p.getByLabel('Connect Gauzy').uncheck();
		await button('Disconnect Gauzy only').click();
		await p.getByText('Saved').waitFor();
		assert.equal(calls.at(-1).postDataJSON().enabled, false);
		await p.getByLabel('Connect Gauzy').check();
		await button('Save profiles').click();
		await button('Review Help Center title').click();
		await p.getByText('Public guide').waitFor();
		await button('Review Docs title').click();
		await p.getByText('Time tracking policy').waitFor();
		assert.equal(await p.getByText('Public guide').count(), 0);
		assert.equal(await button('Share title for up to 5 minutes').count(), 1);
		assert.equal(await p.getByText('docs-reviewers').count(), 1);
		assert.equal(await button('Review Help Center title').getAttribute('aria-expanded'), 'false');
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320);
		if (process.env.SCREENSHOT_DIR) {
			await p.setViewportSize({ width: 320, height: 1400 });
			await p.locator('main').screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'docs.png') });
			await p.setViewportSize({ width: 900, height: 1600 });
			await p.evaluate(() => {
				document.documentElement.dir = 'rtl';
				document.documentElement.lang = 'he';
			});
			await button('Withdraw title').scrollIntoViewIfNeeded();
			await p.locator('main').screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'docs-rtl.png') });
			await p.evaluate(() => {
				document.documentElement.dir = 'ltr';
				document.documentElement.lang = 'en';
			});
			await p.setViewportSize({ width: 320, height: 460 });
		}
		await button('Share title for up to 5 minutes').click();
		await p.getByText('Saved').waitFor();
		assert.ok(new URL(calls.at(-1).url()).pathname.endsWith('/document-title'));
		assert.deepEqual(calls.at(-1).postDataJSON(), { action: 'publish', approval: 'docs-preview' });
		await button('Review Docs title').click();
		await button('Withdraw title').click();
		await p.getByText('Saved').waitFor();
		assert.ok(new URL(calls.at(-1).url()).pathname.endsWith('/document-title'));
		assert.deepEqual(calls.at(-1).postDataJSON(), { action: 'withdraw', approval: 'docs-preview' });
		await button('Review Help Center title').click();
		await p.getByText('Public guide').waitFor();
		assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320);
		if (process.env.SCREENSHOT_DIR) {
			await p.setViewportSize({ width: 320, height: 1600 });
			await p.locator('main').screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'administration.png') });
			await p.setViewportSize({ width: 320, height: 460 });
		}
		await button('Share title for up to 5 minutes').click();
		await p.getByText('Saved').waitFor();
		await p.getByText('Public guide').waitFor({ state: 'hidden' });
		assert.deepEqual(calls.at(-1).postDataJSON(), { action: 'publish', approval: 'preview' });
		await button('Review Help Center title').click();
		await button('Withdraw title').waitFor();
		assert.equal(await button('Share title for up to 5 minutes').count(), 0);
		await button('Withdraw title').click();
		await p.getByText('Saved').waitFor();
		assert.deepEqual(calls.at(-1).postDataJSON(), { action: 'withdraw', approval: 'withdrawal' });
		await p.evaluate(() => window.change('orgB', 'admin'));
		await button('Company profiles').waitFor({ state: 'hidden' });
		assert.equal(await p.getByRole('textbox').count(), 0);
		assert.equal(await p.getByLabel('company-guide').count(), 0);
		assert.deepEqual(errors, []);
		console.log(
			'PASS disabled, membership, ask, profile conflict, connection, Docs and Help Center approval, withdrawal, narrow viewport and scope switch.'
		);
	} finally {
		await browser.close();
	}
}
run().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
