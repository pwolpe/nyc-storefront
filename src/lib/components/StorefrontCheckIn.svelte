<script lang="ts">
	import type { LiveReconciliation } from '$lib/types';
	import { liveSignals } from '$lib/liveSignals.svelte';
	import {
		clearClientReconciliation,
		recordClientReconciliation
	} from '$lib/clientCache';

	interface Props {
		bbl: string;
		address: string;
		borough: string;
		clusterId: string;
		segmentId: string;
		dofYear: number;
		dofWasOccupied: boolean;
		liveReconciliation: LiveReconciliation | null;
		compactTrigger?: boolean;
		showBanner?: boolean;
		showTrigger?: boolean;
		onUpdated?: (rec: LiveReconciliation | null) => void;
	}

	let {
		bbl,
		address,
		borough,
		clusterId,
		segmentId,
		dofYear,
		dofWasOccupied,
		liveReconciliation,
		compactTrigger = false,
		showBanner = true,
		showTrigger = true,
		onUpdated
	}: Props = $props();

	let modalOpen = $state(false);
	let reportedStatus = $state<'open' | 'vacant' | 'construction'>('open');
	let businessNameHint = $state('');
	let note = $state('');
	let photoDataUrl = $state<string | null>(null);
	let photoFileName = $state('');
	let submitting = $state(false);
	let errorMsg = $state('');
	let successMsg = $state('');

	// Inline admin moderation state (only visible when signed into /stats or in local dev)
	let editOpen = $state(false);
	let editStatus = $state<LiveReconciliation['status']>('reopened');
	let editName = $state('');
	let editNote = $state('');
	let modBusy = $state(false);
	let modError = $state('');

	// Reset open modals/drafts when client-side navigating to a different building
	$effect(() => {
		const _bbl = bbl;
		modalOpen = false;
		editOpen = false;
		businessNameHint = '';
		note = '';
		photoDataUrl = null;
		photoFileName = '';
		errorMsg = '';
		successMsg = '';
		modError = '';
	});

	const canModerate = $derived(liveSignals.canModerate);
	const isCommunityOrAdmin = $derived(
		liveReconciliation?.source === 'user_photo' || liveReconciliation?.source === 'admin'
	);

	function openModal() {
		reportedStatus = dofWasOccupied ? 'vacant' : 'open';
		businessNameHint = '';
		note = '';
		photoDataUrl = null;
		photoFileName = '';
		errorMsg = '';
		successMsg = '';
		modalOpen = true;
	}

	function closeModal() {
		if (submitting) return;
		modalOpen = false;
	}

	function startAdminEdit() {
		if (!liveReconciliation) return;
		editStatus = liveReconciliation.status;
		editName = liveReconciliation.businessName || '';
		editNote = liveReconciliation.note || '';
		modError = '';
		editOpen = true;
	}

	async function downscaleImageToDataUrl(file: File): Promise<string> {
		const rawDataUrl = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result || ''));
			reader.onerror = () => reject(new Error('Could not read file'));
			reader.readAsDataURL(file);
		});

		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error('Invalid image'));
			el.src = rawDataUrl;
		});

		const maxDim = 960;
		const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
		const w = Math.max(1, Math.round(img.width * scale));
		const h = Math.max(1, Math.round(img.height * scale));

		const canvas = document.createElement('canvas');
		canvas.width = w;
		canvas.height = h;
		const ctx = canvas.getContext('2d');
		if (!ctx) return rawDataUrl;
		ctx.drawImage(img, 0, 0, w, h);
		return canvas.toDataURL('image/jpeg', 0.82);
	}

	async function handleFileChange(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		errorMsg = '';
		if (!file) {
			photoDataUrl = null;
			photoFileName = '';
			return;
		}
		if (!file.type.startsWith('image/')) {
			errorMsg = 'Please select a photo (JPEG, PNG, or WebP).';
			return;
		}
		try {
			photoDataUrl = await downscaleImageToDataUrl(file);
			photoFileName = file.name;
		} catch {
			errorMsg = 'Could not read that image. Try a standard camera photo.';
		}
	}

	async function submitCheckIn(e: SubmitEvent) {
		e.preventDefault();
		errorMsg = '';
		successMsg = '';
		if (!photoDataUrl) {
			errorMsg = 'Attach a street-level photo of the storefront so AI can verify the change.';
			return;
		}
		submitting = true;
		try {
			const res = await fetch('/api/check-in', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					bbl,
					address,
					borough,
					clusterId,
					segmentId,
					dofYear,
					dofWasOccupied,
					reportedStatus,
					businessNameHint: businessNameHint.trim() || undefined,
					note: note.trim() || undefined,
					imageDataUrl: photoDataUrl
				})
			});
			const data = (await res.json()) as {
				accepted?: boolean;
				reason?: string;
				reconciliation?: LiveReconciliation;
				verification?: { summary?: string };
			};
			if (!res.ok || !data.accepted || !data.reconciliation) {
				errorMsg = data.reason || 'Photo could not be verified. Try a clearer straight-on storefront shot.';
				return;
			}
			recordClientReconciliation(data.reconciliation);
			liveSignals.record(data.reconciliation);
			onUpdated?.(data.reconciliation);
			successMsg = data.verification?.summary
				? `Verified & live: ${data.verification.summary}`
				: 'Verified and added to the live NYC ledger.';
			setTimeout(() => {
				modalOpen = false;
			}, 1100);
		} catch {
			errorMsg = 'Network error while verifying photo — please try again.';
		} finally {
			submitting = false;
		}
	}

	async function saveAdminEdit(e: SubmitEvent) {
		e.preventDefault();
		modBusy = true;
		modError = '';
		try {
			const res = await fetch('/api/live-reconciliations', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					bbl,
					status: editStatus,
					businessName: editName.trim(),
					note: editNote.trim(),
					address,
					borough,
					clusterId,
					segmentId,
					dofYear
				})
			});
			const data = (await res.json()) as { ok?: boolean; error?: string; record?: LiveReconciliation };
			if (!res.ok || !data.record) {
				modError = data.error || 'Could not save edit.';
				return;
			}
			recordClientReconciliation(data.record);
			liveSignals.record(data.record);
			onUpdated?.(data.record);
			editOpen = false;
		} catch {
			modError = 'Network error saving edit.';
		} finally {
			modBusy = false;
		}
	}

	async function revertLiveUpdate(restorePrevious: boolean) {
		modBusy = true;
		modError = '';
		try {
			const url = `/api/live-reconciliations?bbl=${encodeURIComponent(bbl)}${restorePrevious ? '&restorePrevious=1' : ''}`;
			const res = await fetch(url, { method: 'DELETE' });
			const data = (await res.json()) as { ok?: boolean; restored?: LiveReconciliation | null; error?: string };
			if (!res.ok) {
				modError = data.error || 'Could not revert update.';
				return;
			}
			if (data.restored) {
				recordClientReconciliation(data.restored);
				liveSignals.record(data.restored);
				onUpdated?.(data.restored);
			} else {
				clearClientReconciliation(bbl);
				liveSignals.remove(bbl);
				onUpdated?.(null);
			}
			editOpen = false;
		} catch {
			modError = 'Network error reverting update.';
		} finally {
			modBusy = false;
		}
	}

	const statusBadgeLabel = $derived.by(() => {
		if (!liveReconciliation) return '';
		switch (liveReconciliation.status) {
			case 'reopened':
				return 'Open';
			case 'closed':
				return 'Closed';
			case 'vacant':
				return 'Vacant';
			case 'demolished':
				return 'Demolished';
			case 'redevelopment':
				return 'Construction';
		}
	});
</script>

<!-- Provenance Banner for Community / Admin Updates (plus subtle inline moderation for signed-in admins) -->
{#if showBanner && liveReconciliation && (isCommunityOrAdmin || canModerate)}
	<div
		class="comm-strip"
		class:is-community={liveReconciliation.source === 'user_photo'}
		class:is-admin={liveReconciliation.source === 'admin'}
		class:is-system={!isCommunityOrAdmin}
	>
		<div class="cs-top">
			<div class="cs-meta">
				{#if liveReconciliation.source === 'user_photo'}
					<span class="cs-badge community">Community Photo · AI-Verified</span>
				{:else if liveReconciliation.source === 'admin'}
					<span class="cs-badge admin">Admin-Verified Update</span>
				{:else}
					<span class="cs-badge system">Live Override · {liveReconciliation.source.replace('_', ' ')}</span>
				{/if}
				<span class="cs-status">
					<strong>{statusBadgeLabel}</strong>: {liveReconciliation.businessName}
				</span>
				{#if liveReconciliation.verifiedAt}
					<span class="cs-date">{liveReconciliation.verifiedAt.slice(0, 10)}</span>
				{/if}
			</div>

			{#if canModerate}
				<div class="cs-actions">
					<button
						type="button"
						class="cs-btn"
						disabled={modBusy}
						onclick={() => (editOpen ? (editOpen = false) : startAdminEdit())}
					>
						{editOpen ? 'Close' : 'Edit'}
					</button>
					<button
						type="button"
						class="cs-btn danger"
						disabled={modBusy}
						onclick={() => revertLiveUpdate(Boolean(liveReconciliation?.previousRecord))}
						title={liveReconciliation.previousRecord
							? 'Revert to the previous record before this update'
							: 'Delete this override and revert to NYC DOF/Places records'}
					>
						Revert
					</button>
				</div>
			{/if}
		</div>

		{#if liveReconciliation.note}
			<p class="cs-note">{liveReconciliation.note}</p>
		{/if}

		{#if liveReconciliation.photoSignals && liveReconciliation.photoSignals.length > 0}
			<div class="cs-signals">
				{#each liveReconciliation.photoSignals as sig}
					<span class="cs-sig">{sig}</span>
				{/each}
			</div>
		{/if}

		{#if editOpen && canModerate}
			<form class="cs-edit-form" onsubmit={saveAdminEdit}>
				<div class="cs-edit-row">
					<label>
						<span>Status</span>
						<select bind:value={editStatus}>
							<option value="reopened">Open / Reopened</option>
							<option value="vacant">Vacant</option>
							<option value="closed">Closed</option>
							<option value="redevelopment">Construction / Redev</option>
							<option value="demolished">Demolished</option>
						</select>
					</label>
					<label class="grow">
						<span>Business / Label</span>
						<input type="text" bind:value={editName} maxlength="80" placeholder="Business name or label" />
					</label>
				</div>
				<label class="cs-note-field">
					<span>Note</span>
					<input type="text" bind:value={editNote} maxlength="220" placeholder="Optional verification note" />
				</label>
				{#if modError}
					<p class="cs-err">{modError}</p>
				{/if}
				<div class="cs-edit-foot">
					<button type="submit" class="cs-save" disabled={modBusy}>
						{modBusy ? 'Saving…' : 'Save update'}
					</button>
					{#if liveReconciliation.previousRecord}
						<button
							type="button"
							class="cs-btn danger"
							disabled={modBusy}
							onclick={() => revertLiveUpdate(false)}
						>
							Clear completely
						</button>
					{/if}
				</div>
			</form>
		{/if}
	</div>
{/if}

<!-- Compact Trigger Button -->
{#if showTrigger}
	<button
		type="button"
		class={compactTrigger ? 'spot-inline-btn' : 'spot-btn'}
		onclick={openModal}
		title="Walking past {address}? Snap a storefront photo so AI can verify and update the live NYC ledger"
	>
		<span class="spot-dot" aria-hidden="true"></span>
		<span>{liveReconciliation?.source === 'user_photo' ? 'Update photo check-in' : 'Spot a change?'}</span>
	</button>
{/if}

{#if modalOpen}
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="ci-backdrop" onclick={closeModal}>
		<div
			class="ci-modal"
			role="dialog"
			tabindex="-1"
			aria-modal="true"
			aria-labelledby="ci-title"
			onclick={(e) => e.stopPropagation()}
		>
			<div class="ci-head">
				<div>
					<span class="ci-kicker">COMMUNITY PHOTO CHECK-IN</span>
					<h3 id="ci-title">{address}</h3>
				</div>
				<button type="button" class="ci-close" onclick={closeModal} aria-label="Close">✕</button>
			</div>

			<p class="ci-sub">
				Snap a street-level storefront photo. Gemini Vision verifies signage and status before updating the live NYC map — tagged clearly as a community photo check-in.
			</p>

			<form class="ci-form" onsubmit={submitCheckIn}>
				<div class="ci-field">
					<span class="ci-lbl">What’s on the ground floor right now?</span>
					<div class="ci-seg" role="radiogroup" aria-label="Observed storefront status">
						<button
							type="button"
							class="ci-opt"
							class:active={reportedStatus === 'open'}
							onclick={() => (reportedStatus = 'open')}
						>
							Open business
						</button>
						<button
							type="button"
							class="ci-opt"
							class:active={reportedStatus === 'vacant'}
							onclick={() => (reportedStatus = 'vacant')}
						>
							Vacant / Closed
						</button>
						<button
							type="button"
							class="ci-opt"
							class:active={reportedStatus === 'construction'}
							onclick={() => (reportedStatus = 'construction')}
						>
							Construction
						</button>
					</div>
				</div>

				{#if reportedStatus === 'open'}
					<label class="ci-field">
						<span class="ci-lbl">Business name (optional — AI also reads signage)</span>
						<input
							type="text"
							bind:value={businessNameHint}
							maxlength="80"
							placeholder="e.g., La Cabra Bakery"
						/>
					</label>
				{/if}

				<label class="ci-field">
					<span class="ci-lbl">Storefront photo (required for AI verification)</span>
					<div class="ci-upload" class:has-img={Boolean(photoDataUrl)}>
						<input
							type="file"
							accept="image/*"
							capture="environment"
							onchange={handleFileChange}
						/>
						{#if photoDataUrl}
							<img src={photoDataUrl} alt="Storefront preview" class="ci-preview" />
							<span class="ci-fname">{photoFileName || 'Photo attached'} · Click to replace</span>
						{:else}
							<span class="ci-up-cta">Take or choose storefront photo</span>
							<span class="ci-up-hint">Shows ground floor &amp; signage · resized automatically</span>
						{/if}
					</div>
				</label>

				<label class="ci-field">
					<span class="ci-lbl">Quick note (optional)</span>
					<input
						type="text"
						bind:value={note}
						maxlength="160"
						placeholder="e.g., Just opened last week / papered over with For Lease sign"
					/>
				</label>

				{#if errorMsg}
					<div class="ci-alert error">{errorMsg}</div>
				{/if}
				{#if successMsg}
					<div class="ci-alert ok">{successMsg}</div>
				{/if}

				<div class="ci-foot">
					<button type="button" class="ci-cancel" onclick={closeModal} disabled={submitting}>
						Cancel
					</button>
					<button type="submit" class="ci-submit" disabled={submitting || !photoDataUrl}>
						{submitting ? 'Verifying with Vision AI…' : 'Verify & update live ledger'}
					</button>
				</div>
			</form>
		</div>
	</div>
{/if}

<style>
	.comm-strip {
		border: 1px solid rgba(2, 132, 199, 0.28);
		background: #f0f9ff;
		border-radius: 8px;
		padding: 9px 12px;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.comm-strip.is-admin {
		border-color: rgba(79, 70, 229, 0.28);
		background: #eef2ff;
	}

	.comm-strip.is-system {
		border-color: var(--rule);
		background: var(--quiet);
	}

	.cs-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
	}

	.cs-meta {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
		font-size: 12px;
		color: var(--ink);
	}

	.cs-badge {
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 700;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		padding: 2px 7px;
		border-radius: 999px;
	}

	.cs-badge.community {
		background: #0284c7;
		color: #ffffff;
	}

	.cs-badge.admin {
		background: #4f46e5;
		color: #ffffff;
	}

	.cs-badge.system {
		background: var(--surface, #fff);
		border: 1px solid var(--line);
		color: var(--ink-soft);
	}

	.cs-date {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.cs-note {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.45;
		color: var(--ink-soft);
	}

	.cs-signals {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.cs-sig {
		font-family: var(--font-mono);
		font-size: 10px;
		padding: 1px 6px;
		border-radius: 4px;
		background: rgba(255, 255, 255, 0.72);
		border: 1px solid rgba(2, 132, 199, 0.22);
		color: #075985;
	}

	.cs-actions {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}

	.cs-btn {
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-weight: 600;
		padding: 3px 8px;
		border-radius: 5px;
		border: 1px solid rgba(17, 17, 17, 0.16);
		background: #ffffff;
		color: var(--ink);
		cursor: pointer;
	}

	.cs-btn:hover:not(:disabled) {
		background: var(--quiet);
	}

	.cs-btn.danger {
		color: var(--red, #b91c1c);
		border-color: rgba(185, 28, 28, 0.28);
	}

	.cs-btn.danger:hover:not(:disabled) {
		background: #fef2f2;
	}

	.cs-edit-form {
		margin-top: 6px;
		padding-top: 8px;
		border-top: 1px dashed rgba(17, 17, 17, 0.15);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.cs-edit-row {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	.cs-edit-form label {
		display: flex;
		flex-direction: column;
		gap: 3px;
		font-size: 11px;
		color: var(--muted);
	}

	.cs-edit-form label.grow {
		flex: 1 1 160px;
	}

	.cs-edit-form select,
	.cs-edit-form input {
		font: inherit;
		font-size: 12.5px;
		padding: 5px 8px;
		border-radius: 5px;
		border: 1px solid var(--line);
		background: #fff;
		color: var(--ink);
	}

	.cs-edit-foot {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.cs-save {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 5px 10px;
		border-radius: 5px;
		border: none;
		background: var(--ink, #111);
		color: #fff;
		cursor: pointer;
	}

	.cs-err {
		margin: 0;
		font-size: 11.5px;
		color: var(--red, #b91c1c);
	}

	.spot-btn {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 6px 11px;
		border-radius: 7px;
		border: 1px solid var(--line);
		background: var(--surface, #fff);
		color: var(--ink-soft);
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		cursor: pointer;
		transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
	}

	.spot-btn:hover {
		border-color: #0284c7;
		color: #0369a1;
		background: #f0f9ff;
	}

	.spot-inline-btn {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 0;
		border: none;
		background: transparent;
		color: var(--muted);
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 500;
		cursor: pointer;
		transition: color 0.14s ease;
	}

	.spot-inline-btn:hover {
		color: #0369a1;
	}

	.spot-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #0284c7;
	}

	.ci-backdrop {
		position: fixed;
		inset: 0;
		z-index: 1000;
		background: rgba(15, 23, 42, 0.56);
		backdrop-filter: blur(4px);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 16px;
	}

	.ci-modal {
		width: 100%;
		max-width: 460px;
		max-height: 92dvh;
		overflow-y: auto;
		background: #ffffff;
		border: 1px solid var(--line);
		border-radius: 12px;
		padding: 18px 20px;
		box-shadow: 0 22px 48px rgba(0, 0, 0, 0.25);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.ci-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
	}

	.ci-kicker {
		font-family: var(--font-mono);
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.08em;
		color: #0284c7;
	}

	.ci-head h3 {
		margin: 2px 0 0;
		font-size: 18px;
		font-weight: 700;
		color: var(--ink);
	}

	.ci-close {
		border: none;
		background: transparent;
		font-size: 16px;
		color: var(--muted);
		cursor: pointer;
		padding: 2px 6px;
	}

	.ci-sub {
		margin: 0;
		font-size: 12.5px;
		line-height: 1.48;
		color: var(--muted);
	}

	.ci-form {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.ci-field {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.ci-lbl {
		font-size: 12px;
		font-weight: 600;
		color: var(--ink-soft);
	}

	.ci-field input[type='text'] {
		font: inherit;
		font-size: 13.5px;
		padding: 8px 10px;
		border-radius: 7px;
		border: 1px solid var(--line);
		color: var(--ink);
	}

	.ci-seg {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 6px;
	}

	.ci-opt {
		font-family: var(--font-mono);
		font-size: 11px;
		font-weight: 600;
		padding: 8px 6px;
		border-radius: 7px;
		border: 1px solid var(--line);
		background: var(--quiet);
		color: var(--ink-soft);
		cursor: pointer;
	}

	.ci-opt.active {
		background: var(--ink);
		border-color: var(--ink);
		color: #ffffff;
	}

	.ci-upload {
		position: relative;
		border: 1.5px dashed var(--line);
		border-radius: 9px;
		padding: 16px 12px;
		text-align: center;
		background: var(--quiet);
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		cursor: pointer;
	}

	.ci-upload.has-img {
		padding: 10px;
		border-style: solid;
		border-color: rgba(2, 132, 199, 0.35);
		background: #f0f9ff;
	}

	.ci-upload input[type='file'] {
		position: absolute;
		inset: 0;
		opacity: 0;
		cursor: pointer;
	}

	.ci-up-cta {
		font-size: 13px;
		font-weight: 600;
		color: var(--ink);
	}

	.ci-up-hint,
	.ci-fname {
		font-family: var(--font-mono);
		font-size: 10.5px;
		color: var(--muted);
	}

	.ci-preview {
		width: 100%;
		max-height: 180px;
		object-fit: cover;
		border-radius: 6px;
	}

	.ci-alert {
		font-size: 12.5px;
		line-height: 1.45;
		padding: 9px 11px;
		border-radius: 7px;
	}

	.ci-alert.error {
		background: #fef2f2;
		border: 1px solid rgba(185, 28, 28, 0.25);
		color: #991b1b;
	}

	.ci-alert.ok {
		background: #ecfdf5;
		border: 1px solid rgba(22, 121, 75, 0.28);
		color: #065f46;
	}

	.ci-foot {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 2px;
	}

	.ci-cancel {
		font-size: 12.5px;
		padding: 8px 12px;
		border-radius: 7px;
		border: 1px solid var(--line);
		background: #fff;
		color: var(--ink-soft);
		cursor: pointer;
	}

	.ci-submit {
		font-size: 12.5px;
		font-weight: 600;
		padding: 8px 14px;
		border-radius: 7px;
		border: none;
		background: #0284c7;
		color: #fff;
		cursor: pointer;
	}

	.ci-submit:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}
</style>
