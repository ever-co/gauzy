import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CompanyAnswer } from './CompanyConsultation';

const t = (_key: string, fallback: string) => fallback;

describe('Company SI evidence', () => {
	it('escapes the answer and renders only structured record references', () => {
		const html = renderToStaticMarkup(
			createElement(CompanyAnswer, {
				t,
				result: {
					answer: '<img src=x> [fake](https://other.invalid)',
					evidence: [{ source: 'catalog', recordId: 'item1', observedAt: 1000 }]
				}
			})
		);
		expect(html).not.toContain('<img');
		expect(html).not.toContain('<a ');
		expect(html).toContain('<bdi>item1</bdi>');
		expect(html.match(/<li>/g)).toHaveLength(1);
	});
	it('names missing evidence without a fabricated answer', () => {
		const html = renderToStaticMarkup(createElement(CompanyAnswer, { t, result: { answer: null, evidence: [] } }));
		expect(html).toContain('No approved evidence found');
		expect(html).not.toContain('<li>');
	});
});
