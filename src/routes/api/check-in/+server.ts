import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { LiveReconciliation } from '$lib/types';
import {
	checkAiRateLimit,
	getClientIpSafe,
	isBotRequest
} from '$lib/server/aiGuard';
import { recordLiveReconciliation } from '$lib/server/liveLedger';
import { invalidateBuildingBriefCache } from '$lib/server/briefCache';
import {
	callOpenRouter,
	getDefaultModel,
	getFastModel,
	getOpenRouterKey
} from '$lib/server/openrouter';

const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const MAX_DATA_URL_CHARS = 2_800_000; // ~2 MB binary image after base64

const CHECKIN_SYSTEM_PROMPT = `You verify user-submitted street-level storefront photos for NYC Storefront Vacancy.
Examine the uploaded photo strictly and conservatively:
1. First decide if this is a genuine, readable street-level photo of a building storefront/commercial ground floor (reject selfies, memes, screenshots, blank/blurry frames, indoor non-storefront photos, or unrelated scenes).
2. Classify the ground-floor commercial storefront visible in the photo:
   - "open": Active operating business with clear signage, open door/awning, lit retail interior, café/restaurant seating, or merchandise.
   - "vacant": Empty interior, papered/brown-papered windows, "For Lease" / "For Rent" / "Available" sign, rolled-down shutter with no business signage, or gutted empty space.
   - "construction": Active plywood construction shed/barrier, scaffolding blocking storefront, active demolition, or major interior buildout.
   - "unclear": Cannot determine storefront status reliably from the photo.
3. Read any visible business name directly from signage (null if none visible).

Return STRICT JSON:
{
  "isStorefrontPhoto": true | false,
  "observedStatus": "open" | "vacant" | "construction" | "unclear",
  "detectedBusinessName": string | null,
  "confidence": "high" | "medium" | "low",
  "matchesReport": true | false,
  "summary": "One crisp factual sentence (<= 140 chars) describing what the photo visibly shows.",
  "signals": ["1 to 3 short visual tags like 'Signage visible', 'For Lease sign', 'Plywood barrier'"]
}`;

function parseJsonLoose(raw: string): Record<string, unknown> | null {
	const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
	try {
		return JSON.parse(cleaned) as Record<string, unknown>;
	} catch {
		const m = cleaned.match(/\{[\s\S]*\}/);
		if (!m) return null;
		try {
			return JSON.parse(m[0]) as Record<string, unknown>;
		} catch {
			return null;
		}
	}
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	if (isBotRequest(request)) {
		return json({ accepted: false, reason: 'Automated requests are not allowed.' }, { status: 403 });
	}

	const apiKey = getOpenRouterKey(platform);
	if (!apiKey) {
		return json(
			{ accepted: false, reason: 'AI photo verification is not configured on this server.' },
			{ status: 503 }
		);
	}

	const ip = getClientIpSafe(getClientAddress, request);
	if (checkAiRateLimit('check-in', ip, 10, 1000 * 60 * 10)) {
		return json(
			{ accepted: false, reason: 'Too many check-ins from this connection — please wait a few minutes.' },
			{ status: 429 }
		);
	}

	let body: {
		bbl?: string;
		address?: string;
		borough?: string;
		clusterId?: string;
		segmentId?: string;
		dofYear?: number;
		dofWasOccupied?: boolean;
		reportedStatus?: 'open' | 'vacant' | 'construction';
		businessNameHint?: string;
		note?: string;
		imageDataUrl?: string;
	};
	try {
		body = await request.json();
	} catch {
		return json({ accepted: false, reason: 'Invalid request payload.' }, { status: 400 });
	}

	const bbl = String(body.bbl || '').split('.')[0].replace(/\D/g, '').trim();
	if (!/^[1-5]\d{9}$/.test(bbl)) {
		return json({ accepted: false, reason: 'Invalid NYC BBL.' }, { status: 400 });
	}

	const reportedStatus = body.reportedStatus;
	if (reportedStatus !== 'open' && reportedStatus !== 'vacant' && reportedStatus !== 'construction') {
		return json({ accepted: false, reason: 'Choose open, vacant, or construction.' }, { status: 400 });
	}

	const imageDataUrl = String(body.imageDataUrl || '').trim();
	if (!imageDataUrl || imageDataUrl.length > MAX_DATA_URL_CHARS || !DATA_URL_RE.test(imageDataUrl)) {
		return json(
			{ accepted: false, reason: 'Please attach a valid storefront JPEG, PNG, or WebP photo (under 2 MB).' },
			{ status: 400 }
		);
	}

	const address = String(body.address || '').trim().slice(0, 100);
	const borough = String(body.borough || '').trim().slice(0, 40);
	const businessNameHint = String(body.businessNameHint || '').trim().slice(0, 80);
	const userNote = String(body.note || '').trim().slice(0, 160);
	const dofYear = Number(body.dofYear) || 2025;

	const userPrompt = [
		`Target NYC building: ${address || `BBL ${bbl}`}${borough ? `, ${borough}` : ''}.`,
		`User reports ground-floor storefront is currently: ${reportedStatus.toUpperCase()}.`,
		businessNameHint ? `User entered business name: "${businessNameHint}".` : '',
		userNote ? `User note: "${userNote}".` : '',
		'Verify whether this uploaded photo genuinely shows a street-level storefront and what status is visibly confirmed.'
	]
		.filter(Boolean)
		.join('\n');

	try {
		const res = await callOpenRouter({
			apiKey,
			model: getDefaultModel(platform),
			fallbackModels: [getFastModel(platform)],
			system: CHECKIN_SYSTEM_PROMPT,
			user: userPrompt,
			imageDataUrl,
			temperature: 0.1,
			maxTokens: 280,
			jsonMode: true,
			timeoutMs: 14000
		});

		const parsed = parseJsonLoose(res.text);
		if (!parsed) {
			return json(
				{ accepted: false, reason: 'Could not read the photo clearly — try a sharper daytime shot of the storefront.' },
				{ status: 422 }
			);
		}

		const isStorefrontPhoto = Boolean(parsed.isStorefrontPhoto);
		const observedStatus =
			parsed.observedStatus === 'open' ||
			parsed.observedStatus === 'vacant' ||
			parsed.observedStatus === 'construction'
				? parsed.observedStatus
				: 'unclear';
		const confidence: 'high' | 'medium' | 'low' =
			parsed.confidence === 'high' || parsed.confidence === 'medium' ? parsed.confidence : 'low';
		const detectedName =
			typeof parsed.detectedBusinessName === 'string' &&
			parsed.detectedBusinessName.trim().length >= 2 &&
			!/^(?:null|none|unknown|n\/a)$/i.test(parsed.detectedBusinessName.trim())
				? parsed.detectedBusinessName.trim().slice(0, 80)
				: null;
		const summary =
			typeof parsed.summary === 'string' && parsed.summary.trim()
				? parsed.summary.trim().slice(0, 180)
				: '';
		const signals = Array.isArray(parsed.signals)
			? parsed.signals
					.map((s) => (typeof s === 'string' ? s.trim().slice(0, 40) : ''))
					.filter(Boolean)
					.slice(0, 3)
			: [];

		const verification = {
			isStorefrontPhoto,
			observedStatus,
			detectedBusinessName: detectedName,
			confidence,
			summary,
			signals
		};

		if (!isStorefrontPhoto) {
			return json(
				{
					accepted: false,
					reason:
						summary ||
						'This photo doesn’t clearly show a street-level storefront. Try stepping back so the ground floor and signage are visible.',
					verification
				},
				{ status: 422 }
			);
		}

		if (observedStatus === 'unclear' || confidence === 'low') {
			return json(
				{
					accepted: false,
					reason:
						summary ||
						'We couldn’t verify the storefront status with enough confidence from this photo. Try a clearer straight-on angle.',
					verification
				},
				{ status: 422 }
			);
		}

		// Require photo to agree with the user's selected status so accidental mis-taps don't flip truth
		if (observedStatus !== reportedStatus) {
			return json(
				{
					accepted: false,
					reason: `The photo looks ${observedStatus} rather than ${reportedStatus} (${summary || 'mismatch'}). Switch the status toggle to "${observedStatus}" if that’s what you meant.`,
					verification
				},
				{ status: 422 }
			);
		}

		let recStatus: LiveReconciliation['status'];
		let recName: string;
		if (observedStatus === 'open') {
			recStatus = 'reopened';
			recName = detectedName || businessNameHint || 'Open storefront';
		} else if (observedStatus === 'construction') {
			recStatus = 'redevelopment';
			recName = businessNameHint || 'Active storefront buildout';
		} else {
			recStatus = body.dofWasOccupied ? 'closed' : 'vacant';
			recName = businessNameHint || (body.dofWasOccupied ? 'Closed storefront' : 'Vacant storefront');
		}

		const combinedNote = summary || userNote || null;
		const saved = recordLiveReconciliation({
			bbl,
			status: recStatus,
			businessName: recName,
			source: 'user_photo',
			verifiedAt: new Date().toISOString(),
			dofYear,
			note: combinedNote,
			confidence,
			address: address || null,
			borough: borough || null,
			clusterId: body.clusterId || null,
			segmentId: body.segmentId || null,
			photoSignals: signals.length > 0 ? signals : null
		});

		if (!saved) {
			return json({ accepted: false, reason: 'Could not save verified update.' }, { status: 500 });
		}

		invalidateBuildingBriefCache(bbl);

		return json({
			accepted: true,
			reconciliation: saved,
			verification
		});
	} catch {
		return json(
			{ accepted: false, reason: 'Verification timed out — please try again in a moment.' },
			{ status: 504 }
		);
	}
};
