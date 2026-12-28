import { nameKeyOf, phoneKeyOf, websiteDomainOf } from './organization-contact-keys';

// cspell:ignore Ruíz Ruiz Müller Muller Björn Bjorn Sàrl étoile ромашка Čapek Capek straße strasse

describe('phoneKeyOf', () => {
	it.each([
		['+1 (555) 010-2030', '15550102030'],
		['0015550102030', '15550102030'],
		['555.010.2030', '5550102030'],
		['+359 88 123 4567', '359881234567']
	])('reads %p as %p', (phone, key) => {
		expect(phoneKeyOf(phone)).toBe(key);
	});

	it.each([undefined, null, '', '  ', 'ask the office', '00'])('has nothing to compare %p by', (phone) => {
		expect(phoneKeyOf(phone)).toBeNull();
	});

	it('holds no more than its column', () => {
		expect(phoneKeyOf('9'.repeat(60))).toHaveLength(32);
	});
});

describe('websiteDomainOf', () => {
	it.each([
		['https://www.Acme.example/about?ref=1', 'acme.example'],
		['acme.example', 'acme.example'],
		['www.acme.example/', 'acme.example'],
		['http://shop.acme.example:8080', 'shop.acme.example'],
		['//acme.example/path', 'acme.example'],
		['acme.example.', 'acme.example'],
		['www.example', 'www.example']
	])('reads %p as %p', (website, domain) => {
		expect(websiteDomainOf(website)).toBe(domain);
	});

	it.each([undefined, null, '', '   ', 'none yet', 'localhost', 'https://'])(
		'has no domain to compare %p by',
		(website) => {
			expect(websiteDomainOf(website)).toBeNull();
		}
	);

	it('holds no more than its column', () => {
		const host = `${'a'.repeat(60)}.`.repeat(6) + 'example';

		expect(websiteDomainOf(`https://${host}`)?.length).toBeLessThanOrEqual(255);
	});
});

describe('nameKeyOf', () => {
	it.each([
		['Ruíz Logistics, S.L.', 'RUIZ LOGISTICS'],
		['Müller & Söhne GmbH', 'müller & söhne'],
		['Acme Inc.', 'ACME'],
		['Acme Co., Ltd.', 'acme'],
		['O’Neill Ltd', "O'Neill"],
		['  The   Mill ', 'the mill'],
		['ООО «Ромашка»', 'Ромашка']
	])('reads %p and %p as the same name', (one, other) => {
		expect(nameKeyOf(one)).toBe(nameKeyOf(other));
		expect(nameKeyOf(one)).not.toBeNull();
	});

	it('is the bare words of the name', () => {
		expect(nameKeyOf('Ruíz Logistics, S.L.')).toBe('ruiz logistics');
		expect(nameKeyOf('Karel Čapek')).toBe('karel capek');
	});

	it.each([
		['Acme North', 'Acme South'],
		['Luz Sá', 'Luz'],
		['Co Design', 'Design'],
		['株式会社', '有限会社']
	])('keeps %p and %p apart', (one, other) => {
		expect(nameKeyOf(one)).not.toBe(nameKeyOf(other));
	});

	it('keeps a name that is nothing but a legal form', () => {
		expect(nameKeyOf('Limited')).toBe('limited');
		expect(nameKeyOf('AG')).toBe('ag');
	});

	it.each([undefined, null, '', '  ', '—'])('has nothing to compare %p by', (name) => {
		expect(nameKeyOf(name)).toBeNull();
	});

	it('holds no more than its column, also where a letter becomes several', () => {
		expect(nameKeyOf('a'.repeat(400))).toHaveLength(255);
		expect(nameKeyOf('ﷺ'.repeat(200))?.length).toBeLessThanOrEqual(255);
	});
});
