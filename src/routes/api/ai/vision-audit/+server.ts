import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type { StreetViewAuditResult } from '$lib/types';
import {
	checkAiRateLimit,
	dedupeInFlight,
	getClientIpSafe,
	isBotRequest
} from '$lib/server/aiGuard';
import { PersistentCache } from '$lib/server/cache';
import { recordWindowSignSighting } from '$lib/server/listingsDb';
import { formatStreetViewAddress, VALID_STREET_VIEW_PANO_RE } from '$lib/streetView';
import {
	callOpenRouter,
	callOpenRouterDecision,
	getDecisionModel,
	getFastModel,
	getOpenRouterKey,
	type DecisionChoiceAnswer,
	type DecisionNoulAnswer
} from '$lib/server/openrouter';

const auditCache = new PersistentCache<StreetViewAuditResult>(
	'ai-vision-audit-d2-v3',
	1000 * 60 * 60 * 24 * 14, // 14 days fresh (Street View imagery changes rarely)
	1500
);

function getMapsKey(platform?: App.Platform): string {
	return (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const orKey = getOpenRouterKey(platform);
	const mapsKey = getMapsKey(platform);
	if (!orKey || !mapsKey) {
		return json({
			configured: false,
			bbl: '',
			visualStatus: 'unclear',
			signageText: null,
			signals: [],
			summary: '',
			discrepancy: null,
			captureDate: null
		} satisfies StreetViewAuditResult);
	}

	let body: {
		bbl?: string;
		address?: string;
		borough?: string;
		clusterId?: string | null;
		zipcode?: string | null;
		lat?: number | null;
		lng?: number | null;
		panoId?: string | null;
		heading?: number | null;
		pitch?: number | null;
		dofVacant?: number;
		dofTotal?: number;
		closed2026?: boolean;
		captureDate?: string | null;
	};
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON' }, { status: 400 });
	}

	const bbl = String(body.bbl || '').replace(/\D/g, '').slice(0, 10);
	if (!/^[1-5]\d{9}$/.test(bbl)) return json({ error: 'Invalid bbl' }, { status: 400 });

	const dofVacant = Number(body.dofVacant) || 0;
	const dofTotal = Number(body.dofTotal) || 0;
	const closed2026 = Boolean(body.closed2026);
	const cacheKey = `${bbl}:${dofVacant}/${dofTotal}${closed2026 ? ':c26' : ''}`;
	const hit = auditCache.get(cacheKey);
	if (hit) return json(hit);

	if (isBotRequest(request)) {
		return json({
			configured: true,
			bbl,
			visualStatus: 'unclear',
			signageText: null,
			signals: [],
			summary: '',
			discrepancy: null,
			captureDate: body.captureDate ?? null
		} satisfies StreetViewAuditResult);
	}

	const clientIp = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('vision-audit', clientIp, 30, 1000 * 60 * 10)) {
		return json({ error: 'Rate limit reached' }, { status: 429 });
	}

	const panoId =
		typeof body.panoId === 'string' && VALID_STREET_VIEW_PANO_RE.test(body.panoId.trim())
			? body.panoId.trim()
			: '';
	const heading =
		typeof body.heading === 'number' && Number.isFinite(body.heading) && body.heading >= 0 && body.heading <= 360
			? Math.round(body.heading * 10) / 10
			: null;
	const pitch =
		typeof body.pitch === 'number' && Number.isFinite(body.pitch) && body.pitch >= -30 && body.pitch <= 45
			? Math.round(body.pitch * 10) / 10
			: 4;

	const location =
		body.address && !body.address.startsWith('BBL ')
			? formatStreetViewAddress(body.address, body.borough || 'New York', body.zipcode)
			: body.lat != null && body.lng != null
				? `${body.lat},${body.lng}`
				: '';
	if (!panoId && !location) {
		return json({
			configured: true,
			bbl,
			visualStatus: 'unclear',
			signageText: null,
			signals: [],
			summary: '',
			discrepancy: null,
			captureDate: body.captureDate ?? null
		} satisfies StreetViewAuditResult);
	}

	try {
		const result = await dedupeInFlight(`vision-audit:${cacheKey}`, async () => {
			// Fetch Street View JPEG matching the exact validated pano & heading shown to the user
			const fetchSv = (usePano: boolean, size = '640x400', fov = 78) => {
				const params = new URLSearchParams({
					size,
					scale: '1',
					fov: String(fov),
					pitch: String(pitch),
					return_error_code: 'true',
					key: mapsKey
				});
				if (usePano && panoId) {
					params.set('pano', panoId);
				} else {
					const fallbackLoc =
						body.lat != null && body.lng != null ? `${body.lat},${body.lng}` : location;
					params.set('location', fallbackLoc);
					params.set('source', 'outdoor');
				}
				if (heading !== null) params.set('heading', String(heading));
				return globalThis.fetch(
					`https://maps.googleapis.com/maps/api/streetview?${params.toString()}`,
					{ signal: AbortSignal.timeout(8000) }
				);
			};

			let svRes = await fetchSv(Boolean(panoId));
			let usedPano = Boolean(panoId);
			if (!svRes.ok && panoId && (location || (body.lat != null && body.lng != null))) {
				svRes = await fetchSv(false);
				usedPano = false;
			}
			if (!svRes.ok) {
				return {
					configured: true,
					bbl,
					visualStatus: 'unclear',
					signageText: null,
					signals: [],
					summary: '',
					discrepancy: null,
					captureDate: body.captureDate ?? null
				} satisfies StreetViewAuditResult;
			}
			const buf = Buffer.from(await svRes.arrayBuffer());
			const mime = svRes.headers.get('content-type') || 'image/jpeg';
			const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;

			const dec = await callOpenRouterDecision({
				apiKey: orKey,
				model: getDecisionModel(platform),
				timeoutMs: 9000,
				signal: request.signal,
				state: [
					`NYC street-level facade photo of ${location}${body.captureDate ? ` (captured ${body.captureDate})` : ''}. Inspect the ground-floor commercial storefront only.`,
					{ type: 'image_url', image_url: { url: dataUrl } }
				],
				questions: {
					visual_status: {
						type: 'choice',
						instructions: 'What is the apparent ground-floor retail status of the storefront in this Street View photo?',
						criteria: {
							open: 'Operating ground-floor business with active signage, window displays, lighting, awnings, or open door',
							vacant: 'Empty, shuttered, papered-over, boarded, or For Lease ground-floor storefront',
							construction: 'Active scaffolding, plywood construction fence, demolition, or heavy storefront buildout',
							unclear: 'Ground floor is blocked by trucks/trees, residential-only, or cannot be determined'
						}
					},
					for_lease_sign: {
						type: 'noul',
						instructions: 'Is a "For Lease", "For Rent", or "Retail Space Available" commercial brokerage sign clearly visible on the ground-floor facade?',
						criteria: {
							true: 'A commercial For Lease / For Rent / Space Available sign or banner is visible',
							false: 'No commercial lease sign is visible'
						}
					},
					shuttered_or_papered: {
						type: 'noul',
						instructions: 'Are the ground-floor storefront windows papered over, boarded up, empty/bare inside, or covered by closed metal roll-down gates?',
						criteria: {
							true: 'Storefront is visibly shuttered, papered, boarded, or stripped bare inside',
							false: 'Storefront is open/active or view is obstructed'
						}
					},
					active_signage: {
						type: 'noul',
						instructions: 'Is active retail business signage, awning, menu, or window merchandise clearly visible at street level?',
						criteria: {
							true: 'Clear active retail signage or merchandise display',
							false: 'No active business signage or obscured'
						}
					}
				}
			});

			const vsAns = dec.answers.visual_status as DecisionChoiceAnswer | undefined;
			const leaseAns = dec.answers.for_lease_sign as DecisionNoulAnswer | undefined;
			const shutAns = dec.answers.shuttered_or_papered as DecisionNoulAnswer | undefined;
			const activeAns = dec.answers.active_signage as DecisionNoulAnswer | undefined;

			const rawChoice = vsAns?.choice;
			const visualStatus: StreetViewAuditResult['visualStatus'] =
				rawChoice === 'open' || rawChoice === 'vacant' || rawChoice === 'construction'
					? rawChoice
					: 'unclear';
			const confidence = Math.round((vsAns?.confidence ?? 0) * 100);

			const signals: string[] = [];
			if ((leaseAns?.noul ?? 0) >= 0.78) signals.push('For Lease sign visible');
			if ((shutAns?.noul ?? 0) >= 0.78) signals.push('Shuttered / papered windows');
			if (visualStatus === 'construction' && (vsAns?.confidence ?? 0) >= 0.75) {
				signals.push('Storefront construction / scaffolding');
			}
			if ((activeAns?.noul ?? 0) >= 0.82 && visualStatus === 'open') {
				signals.push('Active storefront signage');
			}

			let discrepancy: StreetViewAuditResult['discrepancy'] = null;
			const dofAllVacant = dofTotal > 0 && dofVacant >= dofTotal;
			const dofAllOpen = dofTotal > 0 && dofVacant === 0;

			if (
				closed2026 &&
				visualStatus === 'open' &&
				(vsAns?.confidence ?? 0) >= 0.82 &&
				(shutAns?.noul ?? 0) < 0.35 &&
				(leaseAns?.noul ?? 0) < 0.35
			) {
				discrepancy = {
					flagged: true,
					headline: 'Street View capture predates 2026 closure / eviction'
				};
			} else if (
				closed2026 &&
				(visualStatus === 'vacant' || (leaseAns?.noul ?? 0) >= 0.78 || (shutAns?.noul ?? 0) >= 0.78)
			) {
				discrepancy = {
					flagged: true,
					headline:
						(leaseAns?.noul ?? 0) >= 0.78
							? 'For Lease sign on Street View matches 2026 closure'
							: 'Shuttered storefront on Street View matches 2026 closure'
				};
			} else if (
				dofAllVacant &&
				visualStatus === 'open' &&
				(vsAns?.confidence ?? 0) >= 0.82 &&
				(shutAns?.noul ?? 0) < 0.35 &&
				(leaseAns?.noul ?? 0) < 0.35
			) {
				discrepancy = {
					flagged: true,
					headline: 'Street View shows active storefront (vs. DOF vacant)'
				};
			} else if (
				dofAllOpen &&
				(((visualStatus === 'vacant' && (vsAns?.confidence ?? 0) >= 0.82) &&
					((leaseAns?.noul ?? 0) >= 0.75 || (shutAns?.noul ?? 0) >= 0.82)) ||
					(leaseAns?.noul ?? 0) >= 0.88)
			) {
				discrepancy = {
					flagged: true,
					headline:
						(leaseAns?.noul ?? 0) >= 0.78
							? 'For Lease sign visible on Street View (vs. DOF occupied)'
							: 'Storefront appears shuttered on Street View (vs. DOF occupied)'
				};
			}

			const summaryParts: string[] = [];
			if (discrepancy) {
				summaryParts.push(discrepancy.headline);
			} else if (signals.length > 0) {
				summaryParts.push(signals.join(' · '));
			} else if (visualStatus !== 'unclear' && confidence >= 75) {
				summaryParts.push(
					visualStatus === 'open'
						? 'Active ground-floor storefront'
						: visualStatus === 'vacant'
							? 'Vacant / dark storefront'
							: 'Storefront under construction'
				);
			}

			// When a ground-floor "For Lease" / "For Rent" sign is spotted, fetch a zoomed high-res crop (fov 45)
			// ONLY for confirmed signs so small brokerage phone numbers & URLs read crisply.
			let signageText: string | null = null;
			if ((leaseAns?.noul ?? 0) >= 0.72) {
				try {
					let ocrImageUrl = dataUrl;
					try {
						const zoomRes = await fetchSv(usedPano, '1024x640', 45);
						if (zoomRes.ok) {
							const zoomBuf = Buffer.from(await zoomRes.arrayBuffer());
							const zoomMime = zoomRes.headers.get('content-type') || 'image/jpeg';
							ocrImageUrl = `data:${zoomMime};base64,${zoomBuf.toString('base64')}`;
						}
					} catch {
						// Fallback to original wide image
					}
					const ocr = await callOpenRouter({
						apiKey: orKey,
						model: getFastModel(platform),
						imageDataUrl: ocrImageUrl,
						system:
							'You transcribe ONLY legible commercial "For Lease" / "For Rent" / "Space Available" sign details from a street-level photo. Return ONE plain line with brokerage/owner name, phone number, and/or website if clearly readable (max 90 chars). Never guess blurry digits or invent names. If the sign text is unreadable or blurry, reply exactly NONE.',
						user: `Transcribe any clearly readable brokerage name, phone number, or URL from the ground-floor For Lease / For Rent sign at ${location}.`,
						temperature: 0,
						maxTokens: 70,
						timeoutMs: 6500,
						injectTemporalContext: false,
						signal: request.signal
					});
					const cleaned = (ocr.text || '')
						.replace(/^["'`\s]+|["'`\s]+$/g, '')
						.replace(/\s+/g, ' ')
						.trim();
					if (
						cleaned &&
						cleaned.length >= 4 &&
						cleaned.length <= 110 &&
						!/^(?:none|n\/a|unreadable|not\s+readable|cannot\s+read|no\s+sign)/i.test(cleaned)
					) {
						signageText = cleaned;
						recordWindowSignSighting({
							bbl,
							address: body.address ?? null,
							borough: body.borough ?? null,
							clusterId: typeof body.clusterId === 'string' ? body.clusterId.trim() || null : null,
							signageText: cleaned,
							captureDate: body.captureDate ?? null
						});
					}
				} catch {
					// Best-effort sign transcription
				}
			}

			const out: StreetViewAuditResult = {
				configured: true,
				bbl,
				visualStatus,
				confidence,
				signageText,
				signals,
				summary: summaryParts.join(' · '),
				discrepancy,
				captureDate: body.captureDate ?? null
			};

			if (visualStatus !== 'unclear' || signals.length > 0) {
				auditCache.set(cacheKey, out);
			}
			return out;
		});

		return json(result);
	} catch {
		return json({
			configured: true,
			bbl,
			visualStatus: 'unclear',
			signageText: null,
			signals: [],
			summary: '',
			discrepancy: null,
			captureDate: body.captureDate ?? null
		} satisfies StreetViewAuditResult);
	}
};
