import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ICompanyConsultation } from '@gauzy/contracts';
import type { Store } from '@gauzy/ui-core/core';
import type { ChatTranslate } from '../use-chat-translate';
import { chatTheme } from '../chat-theme';
import { CompanyConsultationAdmin } from './CompanyConsultationAdmin';
import { readConsultation } from './CompanyConsultationStream';
import { activeChatHeaders } from './chat-request';

interface Props {
	store: Store;
	conversationId: string;
	baseUrl: string;
	headers: () => Record<string, string>;
	t: ChatTranslate;
}

/** Never put scoped results in the ordinary chat transcript, attachments or provider context. */
export function CompanyConsultation(props: Props) {
	const { store } = props;
	const subscribe = useCallback(
		(notify: () => void) => {
			const org = store.selectedOrganization$.subscribe(notify);
			const persisted = store.organizationId$.subscribe(notify);
			const user = store.user$.subscribe(notify);
			return () => {
				org.unsubscribe();
				persisted.unsubscribe();
				user.unsubscribe();
			};
		},
		[store]
	);
	const identity = () => {
		// The selected and persisted organizations are written separately. Hide either side of a switch.
		if (!store.organizationId || store.selectedOrganization?.id !== store.organizationId) return '';
		return JSON.stringify([
			store.tenantId,
			store.organizationId,
			store.user?.id ?? store.userId,
			props.conversationId
		]);
	};
	const scope = useSyncExternalStore(subscribe, identity, () => '');
	if (!scope || !store.organizationId || !store.tenantId || !(store.user?.id ?? store.userId)) return null;
	return (
		<ScopedQuestion
			key={scope}
			{...props}
			organizationId={store.organizationId}
			current={() => scope === identity()}
		/>
	);
}

function ScopedQuestion({
	baseUrl,
	conversationId,
	headers,
	t,
	organizationId,
	current
}: Props & { organizationId: string; current: () => boolean }) {
	const path = baseUrl + '/api/ever-connect/company-consultation';
	const query = '?organizationId=' + encodeURIComponent(organizationId);
	const endpoint = path + query;
	const [enabled, setEnabled] = useState(false);
	const [controls, setControls] = useState({ profiles: false, evidence: false, documents: false });
	const [expanded, setExpanded] = useState(false);
	const [draft, setDraft] = useState('');
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const [result, setResult] = useState<ICompanyConsultation | null>(null);
	const request = useRef<AbortController | null>(null);

	useEffect(() => {
		const active = activeChatHeaders(headers);
		if (!active) return;
		const probe = new AbortController();
		void fetch(endpoint, { headers: active, signal: probe.signal, redirect: 'error', cache: 'no-store' })
			.then((response) => (response.ok ? response.json() : null))
			.then((data) => {
				if (!probe.signal.aborted) {
					setEnabled(data?.available === true);
					setControls({
						profiles: data?.profiles === true,
						evidence: data?.evidence === true,
						documents: data?.documents === true
					});
				}
			})
			.catch(() => {
				/* Keep ordinary chat available. */
			});
		return () => {
			probe.abort();
			request.current?.abort();
		};
	}, [endpoint, headers]);

	useEffect(() => {
		if (!result) return;
		const timer = setTimeout(() => setResult(null), 60000);
		return () => clearTimeout(timer);
	}, [result]);

	if (!enabled) return null;
	const reset = () => {
		request.current?.abort();
		request.current = null;
		setExpanded(false);
		setResult(null);
		setFailed(false);
		setPending(false);
		setDraft('');
	};

	async function ask() {
		if (!draft.trim() || !current() || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setPending(true);
		setFailed(false);
		setResult(null);
		try {
			const active = activeChatHeaders(headers);
			if (!active) return;
			const requestId = crypto.randomUUID();
			const response = await fetch(
				baseUrl + '/api/ai-chat/conversations/' + encodeURIComponent(conversationId) + '/consultations' + query,
				{
					method: 'POST',
					headers: { ...active, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
					body: JSON.stringify({ question: draft.trim(), requestId }),
					signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
					redirect: 'error',
					cache: 'no-store'
				}
			);
			const data = await readConsultation(response, requestId);
			if (!controller.signal.aborted && current()) {
				setResult(data);
				setDraft('');
			}
		} catch {
			if (!controller.signal.aborted && current()) setFailed(true);
		} finally {
			if (request.current === controller) {
				request.current = null;
				setPending(false);
			}
		}
	}

	const title = t('AI_ASSISTANT.COMPANY_ASK', 'Ask Company SI');
	return (
		<section
			aria-label={title}
			style={{
				padding: '4px 16px',
				fontSize: chatTheme.fontSizeBase,
				maxHeight: '45%',
				overflowY: 'auto',
				flexShrink: 0
			}}
		>
			<button
				type="button"
				aria-expanded={expanded}
				onClick={() => (expanded ? reset() : setExpanded(true))}
				style={{
					background: 'transparent',
					color: 'inherit',
					font: 'inherit',
					fontWeight: 500,
					border: 0,
					padding: '8px 0',
					cursor: 'pointer'
				}}
			>
				{expanded ? t('AI_ASSISTANT.COMPANY_CLOSE', 'Close and clear') : title}
			</button>
			{expanded && (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						void ask();
					}}
					onKeyDown={(event) => {
						if (event.key === 'Escape') {
							event.stopPropagation();
							reset();
						}
					}}
					style={{ display: 'grid', gap: 8, paddingBlockEnd: 8 }}
				>
					<label style={{ display: 'grid', gap: 8 }}>
						<span>{t('AI_ASSISTANT.COMPANY_SCOPE', 'Only this question is sent to Company SI')}</span>
						<textarea
							autoFocus
							value={draft}
							maxLength={4000}
							disabled={pending}
							rows={2}
							onChange={(event) => setDraft(event.currentTarget.value)}
							style={{
								font: 'inherit',
								color: 'inherit',
								background: chatTheme.inputBg,
								border: '1px solid ' + chatTheme.inputBorder,
								borderRadius: chatTheme.controlRadius,
								padding: 8,
								resize: 'vertical',
								minWidth: 0
							}}
						/>
					</label>
					<button
						type="submit"
						disabled={!draft.trim() || pending}
						style={{
							justifySelf: 'start',
							background: chatTheme.userBubbleBg,
							color: '#fff',
							font: 'inherit',
							borderRadius: chatTheme.controlRadius,
							border: 0,
							padding: '8px 16px',
							cursor: pending ? 'wait' : 'pointer',
							opacity: !draft.trim() || pending ? 0.65 : 1
						}}
					>
						{pending ? t('AI_ASSISTANT.COMPANY_WAIT', 'Checking sources…') : title}
					</button>
					<div role="status" aria-live="polite" style={{ overflowWrap: 'anywhere', lineHeight: 1.5 }}>
						{failed && t('AI_ASSISTANT.COMPANY_UNAVAILABLE', 'Company SI is unavailable')}
						{result && <CompanyAnswer result={result} t={t} />}
					</div>
				</form>
			)}
			{expanded && (controls.profiles || controls.evidence || controls.documents) && (
				<CompanyConsultationAdmin
					{...controls}
					path={path}
					query={query}
					headers={headers}
					t={t}
					current={current}
				/>
			)}
		</section>
	);
}

export function CompanyAnswer({ result, t }: { result: ICompanyConsultation; t: ChatTranslate }) {
	return (
		<>
			<div dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
				{result.answer ?? t('AI_ASSISTANT.COMPANY_EMPTY', 'No approved evidence found')}
			</div>
			{result.evidence.length > 0 && (
				<ul style={{ marginBlock: '8px 0', paddingInlineStart: 20, fontVariantNumeric: 'tabular-nums' }}>
					{result.evidence.map((item, index) => (
						<li key={index}>
							<bdi>{item.source}</bdi> · <bdi>{item.recordId}</bdi> ·{' '}
							<bdi>{new Date(item.observedAt * 1000).toLocaleDateString()}</bdi>
						</li>
					))}
				</ul>
			)}
		</>
	);
}
