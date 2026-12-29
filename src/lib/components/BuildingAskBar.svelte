<script lang="ts">
	import type { SuggestedBuildingQuestion } from '$lib/buildingQuestions';
	import type { ProseLinkTarget } from '$lib/proseLinks';
	import LinkedProse from './LinkedProse.svelte';

	interface Props {
		bbl: string;
		address: string;
		focusKey?: string;
		focusLabel?: string | null;
		placeholder?: string;
		suggestions: SuggestedBuildingQuestion[];
		buildContext: () => string;
		proseTargets?: ProseLinkTarget[];
		docked?: boolean;
	}

	let {
		bbl,
		address,
		focusKey = '',
		focusLabel = null,
		placeholder = 'Ask about debt, permits, tenants, history, or asking rent…',
		suggestions,
		buildContext,
		proseTargets = [],
		docked = false
	}: Props = $props();

	let query = $state('');
	let loading = $state(false);
	let activeQuestion = $state('');
	let answer = $state('');
	let citations = $state<Array<{ title: string; url: string }>>([]);
	let webGrounded = $state(false);
	let errorMsg = $state('');
	let showSuggestions = $state(false);
	let boxEl = $state<HTMLDivElement | null>(null);
	let abortCtrl: AbortController | null = null;

	// Reset cleanly when navigating to a different building or switching storefront lenses
	$effect(() => {
		void bbl;
		void focusKey;
		abortCtrl?.abort();
		abortCtrl = null;
		query = '';
		loading = false;
		activeQuestion = '';
		answer = '';
		citations = [];
		webGrounded = false;
		errorMsg = '';
		showSuggestions = false;
	});

	async function ask(qText: string) {
		const clean = qText.trim();
		if (!clean || clean.length < 3) return;
		abortCtrl?.abort();
		const ctrl = new AbortController();
		abortCtrl = ctrl;

		activeQuestion = clean;
		query = '';
		loading = true;
		errorMsg = '';
		answer = '';
		citations = [];
		webGrounded = false;

		try {
			const res = await fetch('/api/ai/building-ask', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				signal: ctrl.signal,
				body: JSON.stringify({
					bbl,
					question: clean,
					context: buildContext()
				})
			});
			const data = (await res.json()) as {
				answer?: string;
				citations?: Array<{ title: string; url: string }>;
				webGrounded?: boolean;
				error?: string;
			};
			if (ctrl.signal.aborted) return;
			if (!res.ok || !data.answer) {
				errorMsg = data.error || 'Could not answer that right now.';
				return;
			}
			answer = data.answer;
			citations = data.citations || [];
			webGrounded = Boolean(data.webGrounded);
		} catch (err) {
			if ((err as { name?: string })?.name === 'AbortError') return;
			errorMsg = 'Connection interrupted — try asking again.';
		} finally {
			if (!ctrl.signal.aborted) loading = false;
		}
	}

	function handleSubmit(e: SubmitEvent) {
		e.preventDefault();
		void ask(query);
	}

	export function askQuestion(qText: string) {
		void ask(qText);
	}

	function clearAnswer() {
		abortCtrl?.abort();
		activeQuestion = '';
		answer = '';
		citations = [];
		errorMsg = '';
		loading = false;
	}
</script>

<div
	class="ask-box"
	class:is-docked={docked}
	bind:this={boxEl}
	role="region"
	aria-label="Ask AI about {focusLabel || address}"
	onfocusin={() => (showSuggestions = true)}
	onfocusout={(e) => {
		const next = e.relatedTarget as Node | null;
		if (!next || !boxEl?.contains(next)) {
			showSuggestions = false;
		}
	}}
>
	{#if !docked}
		<div class="ask-top">
			<span class="ask-kicker">
				<span class="ask-spark" aria-hidden="true">✦</span>
				{focusLabel ? `Ask about ${focusLabel}` : 'Ask this building'}
			</span>
			<span class="ask-sub">NYC records + live web</span>
		</div>
	{/if}

	<form class="ask-form" onsubmit={handleSubmit}>
		{#if docked}
			<span class="ask-spark docked-spark" aria-hidden="true">✦</span>
		{/if}
		<input
			type="text"
			bind:value={query}
			maxlength="240"
			{placeholder}
			aria-label="Ask a question about {focusLabel || address}"
			disabled={loading}
		/>
		<button type="submit" class="ask-send" disabled={loading || query.trim().length < 3}>
			{loading ? '…' : 'Ask →'}
		</button>
	</form>

	{#if suggestions.length > 0 && showSuggestions && !answer && !loading}
		<div class="ask-chips" aria-label="Suggested questions for this building">
			{#each suggestions as s (s.id)}
				<button
					type="button"
					class="ask-chip"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => {
						showSuggestions = false;
						void ask(s.question);
					}}
				>
					{s.label}
				</button>
			{/each}
		</div>
	{/if}

	{#if loading || answer || errorMsg}
		<div class="ask-reply">
			<div class="ar-head">
				<span class="ar-q">“{activeQuestion}”</span>
				<div class="ar-meta">
					{#if webGrounded}
						<span class="ar-src">Records + Web</span>
					{:else if answer}
						<span class="ar-src">NYC Records</span>
					{/if}
					<button type="button" class="ar-clear" onclick={clearAnswer} aria-label="Clear answer">✕</button>
				</div>
			</div>

			{#if loading}
				<p class="ar-loading">Reading all NYC records for {address}…</p>
			{:else if errorMsg}
				<p class="ar-err">{errorMsg}</p>
			{:else if answer}
				<p class="ar-text">
					<LinkedProse text={answer} targets={proseTargets} maxInternal={4} maxExternal={2} />
				</p>
				{#if citations.length > 0}
					<div class="ar-cites">
						{#each citations as c}
							<a href={c.url} target="_blank" rel="noopener noreferrer" class="ar-cite" title={c.url}>
								{c.title} ↗
							</a>
						{/each}
					</div>
				{/if}
			{/if}
		</div>
	{/if}
</div>

<style>
	.ask-box {
		border: 1px solid var(--rule, rgba(24, 24, 27, 0.14));
		border-radius: var(--radius-lg, 12px);
		background: var(--panel, #ffffff);
		box-shadow: var(--shadow-sm, 0 1px 2px rgba(17, 17, 17, 0.05));
		padding: 13px 15px;
		display: flex;
		flex-direction: column;
		gap: 8px;
		transition: border-color 0.14s ease, box-shadow 0.14s ease;
	}

	.ask-box:focus-within {
		border-color: rgba(24, 24, 27, 0.32);
		box-shadow: 0 2px 8px rgba(17, 17, 17, 0.06);
	}

	.ask-box.is-docked {
		border: none;
		border-top: 1px solid var(--rule);
		border-radius: 0;
		background: transparent;
		box-shadow: none;
		padding: 8px 0 0;
		margin-top: 2px;
		gap: 6px;
	}

	.ask-box.is-docked:focus-within {
		border-color: var(--rule);
		box-shadow: none;
	}

	.ask-box.is-docked .ask-form {
		background: var(--page, #f8f8f7);
		border-color: var(--rule, rgba(24, 24, 27, 0.14));
		padding: 3px 4px 3px 10px;
	}

	.ask-box.is-docked .ask-form:focus-within {
		background: #ffffff;
		border-color: var(--ink);
	}

	.docked-spark {
		margin-right: 2px;
	}

	.ask-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.ask-kicker {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.07em;
		text-transform: uppercase;
		color: var(--ink);
	}

	.ask-sub {
		font-family: var(--font-mono);
		font-size: 10px;
		color: var(--muted);
	}

	.ask-form {
		display: flex;
		align-items: center;
		gap: 6px;
		background: #ffffff;
		border: 1px solid rgba(24, 24, 27, 0.18);
		border-radius: 7px;
		padding: 4px 5px 4px 10px;
		transition: border-color 0.14s ease, box-shadow 0.14s ease;
	}

	.ask-form:focus-within {
		border-color: var(--ink);
		box-shadow: 0 0 0 2px rgba(24, 24, 27, 0.08);
	}

	.ask-spark {
		color: var(--accent, #b91c1c);
		font-size: 11px;
		flex: none;
	}

	.ask-form input {
		flex: 1;
		min-width: 0;
		border: none;
		background: transparent;
		font: inherit;
		font-size: 13px;
		color: var(--ink);
		padding: 3px 0;
		outline: none;
	}

	.ask-form input::placeholder {
		color: var(--muted);
	}

	.ask-send {
		flex: none;
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 5px 10px;
		border-radius: 5px;
		border: 1px solid var(--ink, #18181b);
		background: var(--ink, #18181b);
		color: #ffffff;
		cursor: pointer;
		transition: background 0.12s ease, opacity 0.12s ease;
	}

	.ask-send:hover:not(:disabled) {
		background: var(--accent, #b91c1c);
		border-color: var(--accent, #b91c1c);
	}

	.ask-send:disabled {
		opacity: 0.42;
		cursor: default;
	}

	.ask-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.ask-chip {
		font-size: 11.5px;
		font-weight: 500;
		line-height: 1.3;
		padding: 4px 10px;
		border-radius: 999px;
		border: 1px solid rgba(24, 24, 27, 0.16);
		background: #ffffff;
		color: var(--ink-soft);
		cursor: pointer;
		transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
	}

	.ask-chip:hover {
		border-color: var(--ink);
		color: var(--ink);
		background: var(--quiet);
	}

	.ask-reply {
		padding-top: 8px;
		border-top: 1px solid var(--rule);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.ar-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}

	.ar-q {
		font-size: 11.5px;
		font-weight: 600;
		color: var(--muted);
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.ar-meta {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		flex: none;
	}

	.ar-src {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		padding: 1.5px 6px;
		border-radius: 4px;
		background: var(--quiet);
		color: var(--muted);
	}

	.ar-clear {
		border: none;
		background: transparent;
		color: var(--muted);
		font-size: 12px;
		cursor: pointer;
		padding: 0 3px;
	}

	.ar-loading {
		margin: 0;
		font-family: var(--font-mono);
		font-size: 11.5px;
		color: var(--muted);
	}

	.ar-err {
		margin: 0;
		font-size: 12px;
		color: var(--red, #b91c1c);
	}

	.ar-text {
		margin: 0;
		font-size: 13px;
		line-height: 1.55;
		color: var(--ink);
	}

	.ar-cites {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}

	.ar-cite {
		font-family: var(--font-mono);
		font-size: 10.5px;
		padding: 2px 7px;
		border-radius: 4px;
		background: var(--quiet);
		border: 1px solid var(--rule);
		color: var(--ink-soft);
		text-decoration: none;
	}

	.ar-cite:hover {
		color: var(--accent);
		border-color: var(--line);
	}
</style>
