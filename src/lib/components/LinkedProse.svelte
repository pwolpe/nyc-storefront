<script lang="ts">
	import { linkifyProse, type ProseLinkTarget } from '$lib/proseLinks';

	interface Props {
		text: string;
		targets?: ProseLinkTarget[];
		maxInternal?: number;
		maxExternal?: number;
		onAnchorClick?: (href: string) => void;
	}

	let { text, targets = [], maxInternal = 6, maxExternal = 2, onAnchorClick }: Props = $props();

	const tokens = $derived(
		targets.length > 0 && text
			? linkifyProse(text, targets, { maxInternal, maxExternal })
			: text
				? [{ type: 'text' as const, text }]
				: []
	);
</script>

{#each tokens as tok, i (i)}
	{#if tok.type === 'text'}
		{tok.text}
	{:else if tok.external}
		<a
			href={tok.href}
			target="_blank"
			rel="noopener noreferrer"
			class="prose-link is-ext kind-{tok.kind}"
			title={tok.title}
		>{tok.text}<span class="pl-arrow" aria-hidden="true">↗</span></a>
	{:else if tok.href.startsWith('#') && onAnchorClick}
		<a
			href={tok.href}
			class="prose-link is-int kind-{tok.kind}"
			title={tok.title}
			onclick={(e) => {
				e.preventDefault();
				onAnchorClick(tok.href);
			}}
		>{tok.text}</a>
	{:else}
		<a
			href={tok.href}
			class="prose-link is-int kind-{tok.kind}"
			title={tok.title}
		>{tok.text}</a>
	{/if}
{/each}

<style>
	.prose-link {
		color: inherit;
		text-decoration: underline;
		text-decoration-style: dotted;
		text-decoration-color: rgba(24, 24, 27, 0.34);
		text-underline-offset: 3px;
		text-decoration-thickness: 1px;
		transition: color 0.14s ease, text-decoration-color 0.14s ease;
	}

	.prose-link:hover,
	.prose-link:focus-visible {
		color: var(--accent, #b91c1c);
		text-decoration-style: solid;
		text-decoration-color: currentColor;
	}

	.pl-arrow {
		display: inline-block;
		margin-left: 1.5px;
		font-size: 0.72em;
		vertical-align: 0.16em;
		opacity: 0.55;
		text-decoration: none;
		transition: opacity 0.14s ease, transform 0.14s ease;
	}

	.prose-link:hover .pl-arrow {
		opacity: 0.95;
		transform: translate(0.5px, -0.5px);
	}
</style>
