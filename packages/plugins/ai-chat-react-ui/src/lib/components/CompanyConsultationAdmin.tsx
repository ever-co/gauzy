import { useEffect, useRef, useState } from 'react';
import type { ICompanyProfiles, ICompanyTitlePreview } from '@gauzy/contracts';
import type { ChatTranslate } from '../use-chat-translate';
import { chatTheme } from '../chat-theme';

type TitleResource = 'title' | 'document-title';
type Preview = ICompanyTitlePreview & { resource: TitleResource };

interface Props {
	profiles: boolean;
	evidence: boolean;
	documents: boolean;
	path: string;
	query: string;
	headers: () => Record<string, string>;
	t: ChatTranslate;
	current: () => boolean;
}

const buttonStyle = {
	color: 'inherit',
	font: 'inherit',
	background: 'transparent',
	padding: '8px 12px',
	cursor: 'pointer',
	border: '1px solid ' + chatTheme.inputBorder,
	borderRadius: chatTheme.controlRadius
};
const layout = { display: 'grid', gap: 8, minWidth: 0 };

export function CompanyConsultationAdmin({ profiles, evidence, documents, path, query, headers, t, current }: Props) {
	const [catalog, setCatalog] = useState<ICompanyProfiles | null>(null);
	const [preview, setPreview] = useState<Preview | null>(null);
	const [pending, setPending] = useState(false);
	const [status, setStatus] = useState('');
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);
	useEffect(() => {
		if (!preview) return;
		const timer = setTimeout(() => setPreview(null), 60000);
		return () => clearTimeout(timer);
	}, [preview]);

	async function load(resource: 'profiles' | TitleResource, change?: unknown) {
		if (!current() || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setPending(true);
		if (resource !== 'profiles') setPreview(null);
		setStatus('');
		try {
			const response = await fetch(path + '/' + resource + query, {
				method: change ? (resource === 'profiles' ? 'PUT' : 'POST') : 'GET',
				headers: { ...headers(), 'Content-Type': 'application/json' },
				...(change ? { body: JSON.stringify(change) } : {}),
				signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
				cache: 'no-store',
				redirect: 'error'
			});
			if (controller.signal.aborted || !current()) return;
			if (response.status === 409) {
				setStatus(t('AI_ASSISTANT.COMPANY_STALE', 'Settings changed. Review again.'));
				setPreview(null);
				setCatalog(null);
				return;
			}
			if (!response.ok) throw new Error();
			const data = await response.json();
			if (controller.signal.aborted || !current()) return;
			if (resource === 'profiles') setCatalog(data);
			else setPreview(change ? null : { ...data, resource });
			if (change) setStatus(t('AI_ASSISTANT.COMPANY_SAVED', 'Saved'));
		} catch {
			if (!controller.signal.aborted && current())
				setStatus(t('AI_ASSISTANT.COMPANY_UNAVAILABLE', 'Company SI is unavailable'));
		} finally {
			if (request.current === controller) {
				request.current = null;
				setPending(false);
			}
		}
	}

	function review(resource: TitleResource, label: string) {
		const selected = preview?.resource === resource ? preview : null;
		return (
			<div style={layout}>
				<button
					type="button"
					style={buttonStyle}
					disabled={pending}
					aria-expanded={!!selected}
					onClick={() => (selected ? setPreview(null) : void load(resource))}
				>
					{label}
				</button>
				{selected && (
					<div role="group" aria-label={label} style={{ ...layout, paddingInline: 8, paddingBlockEnd: 4 }}>
						{selected.title && (
							<strong dir="auto" style={{ fontWeight: 600 }}>
								{selected.title}
							</strong>
						)}
						<div>
							{t('AI_ASSISTANT.COMPANY_AUDIENCE', 'Audience')} · <bdi>{selected.roles.join(', ')}</bdi>
						</div>
						{selected.title && (
							<button
								type="button"
								disabled={pending}
								style={buttonStyle}
								onClick={() => void load(resource, { action: 'publish', approval: selected.approval })}
							>
								{t('AI_ASSISTANT.COMPANY_PUBLISH', 'Share title for up to 5 minutes')}
							</button>
						)}
						<button
							type="button"
							disabled={pending}
							style={buttonStyle}
							onClick={() => void load(resource, { action: 'withdraw', approval: selected.approval })}
						>
							{t('AI_ASSISTANT.COMPANY_WITHDRAW', 'Withdraw title')}
						</button>
					</div>
				)}
			</div>
		);
	}

	return (
		<div style={{ ...layout, overflowWrap: 'anywhere', paddingBlock: '4px 12px' }}>
			{profiles && (
				<button
					type="button"
					disabled={pending}
					aria-expanded={!!catalog}
					style={buttonStyle}
					onClick={() => (catalog ? setCatalog(null) : void load('profiles'))}
				>
					{t('AI_ASSISTANT.COMPANY_PROFILES', 'Company profiles')}
				</button>
			)}
			{catalog && (
				<fieldset disabled={pending} style={{ ...layout, margin: 0, padding: 8, border: 0 }}>
					<label>
						<input
							type="checkbox"
							checked={catalog.enabled}
							onChange={(event) => setCatalog({ ...catalog, enabled: event.currentTarget.checked })}
						/>{' '}
						{t('AI_ASSISTANT.COMPANY_CONNECT', 'Connect Gauzy')}
					</label>
					{catalog.enabled &&
						catalog.available.map((profile) => (
							<label key={profile}>
								<input
									type="checkbox"
									checked={catalog.profiles.includes(profile)}
									onChange={(event) =>
										setCatalog({
											...catalog,
											profiles: event.currentTarget.checked
												? [...catalog.profiles, profile]
												: catalog.profiles.filter((p) => p !== profile)
										})
									}
								/>{' '}
								<bdi>{profile}</bdi>
							</label>
						))}
					<button
						type="button"
						style={buttonStyle}
						onClick={() =>
							void load('profiles', {
								revision: catalog.revision,
								policy: catalog.policy,
								enabled: catalog.enabled,
								profiles: catalog.profiles
							})
						}
					>
						{catalog.enabled
							? t('AI_ASSISTANT.COMPANY_SAVE', 'Save profiles')
							: t('AI_ASSISTANT.COMPANY_DISCONNECT', 'Disconnect Gauzy only')}
					</button>
				</fieldset>
			)}
			{evidence && review('title', t('AI_ASSISTANT.COMPANY_PREVIEW', 'Review Help Center title'))}
			{documents && review('document-title', t('AI_ASSISTANT.COMPANY_DOCS_PREVIEW', 'Review Docs title'))}
			<div role="status" aria-live="polite">
				{status}
			</div>
		</div>
	);
}
