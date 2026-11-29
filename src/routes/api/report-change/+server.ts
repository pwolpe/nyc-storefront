import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import type { LiveReconciliation } from '$lib/types';
import { invalidateBuildingBriefCache } from '$lib/server/briefCache';
import { recordVerifiedChange } from '$lib/server/changeLog';
import { clearLiveReconciliation, recordLiveReconciliation } from '$lib/server/liveLedger';
import {
	callOpenRouter,
	extractJsonObject,
	getDefaultModel,
	getOpenRouterKey
} from '$lib/server/openrouter';
import { lookupBuildingPlaces } from '$lib/server/places';
import { findLocationByAddressOrCoord } from '$lib/server/pulseIndex';

const ipHits = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
	const now = Date.now();
	const windowMs = 1000 * 60 * 10;
	const arr = (ipHits.get(ip) || []).filter((t) => now - t < windowMs);
	if (arr.length >= 8) return true;
	arr.push(now);
	ipHits.set(ip, arr);
	return false;
}

export const POST: RequestHandler = async ({ request, platform, getClientAddress }) => {
	const ip = (() => {
		try {
			return getClientAddress();
		} catch {
			return 'unknown';
		}
	})();
	if (isRateLimited(ip)) {
		return json(
			{ ok: false, verified: false, message: 'Too many update checks — please wait a few minutes.' },
			{ status: 429 }
		);
	}

	let body: {
		bbl?: string;
		aliases?: string[];
		address?: string;
		borough?: string;
		zipcode?: string;
		lat?: number | null;
		lng?: number | null;
		href?: string;
		dofYear?: number;
		claimType?: 'reopened' | 'closed' | 'demolished' | 'redevelopment' | 'for_lease';
		businessName?: string;
		note?: string;
	};
	try {
		body = await request.json();
	} catch {
		return json({ ok: false, verified: false, message: 'Invalid request body' }, { status: 400 });
	}

	const bbl = (body.bbl || '').split('.')[0].trim();
	const claimType = body.claimType;
	const businessName = (body.businessName || '').trim().slice(0, 80);
	const note = (body.note || '').trim().slice(0, 220);

	if (!/^[1-5]\d{9}$/.test(bbl) || !claimType) {
		return json({ ok: false, verified: false, message: 'Missing BBL or update type' }, { status: 400 });
	}

	const mapsKey = (
		env.GOOGLE_MAPS_API_KEY ||
		(platform?.env as Record<string, string> | undefined)?.GOOGLE_MAPS_API_KEY ||
		''
	).trim();
	const orKey = getOpenRouterKey(platform);

	const aliasSet = new Set(
		(body.aliases || [])
			.map((a) => a.split('.')[0].trim())
			.filter((a) => /^[1-5]\d{9}$/.test(a) && a !== bbl)
	);
	if (body.address || (body.lat != null && body.lng != null)) {
		const loc = findLocationByAddressOrCoord(body.address, body.lat, body.lng);
		if (loc?.bbl && loc.bbl !== bbl) aliasSet.add(loc.bbl);
	}
	const aliasBbls = [...aliasSet];

	// 1. Live Google Places check targeting the claimed business (if any) + exact address
	const livePlaces = mapsKey
		? await lookupBuildingPlaces({
				apiKey: mapsKey,
				bbl,
				address: body.address,
				borough: body.borough,
				zipcode: body.zipcode,
				lat: body.lat,
				lng: body.lng,
				candidateNames: businessName.length >= 3 ? [businessName] : []
			})
		: [];

	let verified = false;
	let verifiedName = businessName;
	let explanation = '';
	let matchedPlace = livePlaces.find(
		(p) =>
			p.isGroundFloorRetail &&
			p.businessStatus === 'OPERATIONAL' &&
			(!businessName || p.name.toLowerCase().includes(businessName.toLowerCase().slice(0, 5)))
	);

	// Fast-path verification via Google Places for reopened or closed
	if (claimType === 'reopened' && matchedPlace && (matchedPlace.reviewCount ?? 0) >= 1) {
		verified = true;
		verifiedName = matchedPlace.name;
		explanation = `Confirmed live on Google Places: ${matchedPlace.name}${matchedPlace.rating ? ` (${matchedPlace.rating.toFixed(1)}★, ${matchedPlace.reviewCount} reviews)` : ''}.`;
	} else if (
		claimType === 'closed' &&
		livePlaces.some((p) => p.isGroundFloorRetail && p.businessStatus === 'CLOSED_PERMANENTLY')
	) {
		const closedP = livePlaces.find((p) => p.isGroundFloorRetail && p.businessStatus === 'CLOSED_PERMANENTLY')!;
		verified = true;
		verifiedName = closedP.name;
		explanation = `Confirmed on Google Places: ${closedP.name} is marked permanently closed.`;
	}

	// 2. Live Web Verification via OpenRouter (:online) whenever Places alone didn't confirm
	if (!verified && orKey) {
		try {
			const ai = await callOpenRouter({
				apiKey: orKey,
				model: getDefaultModel(platform, true),
				system: `You are a fact-checker verifying a reader's local street tip about an NYC storefront.
Search the live web (news, Eater, EV Grieve, Google Maps, DOB permits, broker listings, Instagram) to verify whether the reader's claim about this exact NYC address is supported by public evidence.
Be strict against fake/troll claims, but confirm real openings, closings, demolitions, redevelopments, or active lease listings when corroborated online.
Return strict JSON only:
{"verified":true|false,"businessName":"Verified name or label","explanation":"1 crisp sentence explaining what live evidence confirmed or why it could not be verified yet."}`,
				user: JSON.stringify({
					address: body.address,
					borough: body.borough,
					zipcode: body.zipcode,
					claimType,
					claimedBusinessName: businessName || null,
					readerNote: note || null,
					liveGooglePlaces: livePlaces.map((p) => ({
						name: p.name,
						status: p.businessStatus,
						rating: p.rating,
						reviews: p.reviewCount,
						type: p.primaryType
					}))
				}),
				jsonMode: true,
				temperature: 0.1,
				maxTokens: 240,
				timeoutMs: 16000
			});
			const parsed = extractJsonObject<{
				verified?: boolean;
				businessName?: string;
				explanation?: string;
			}>(ai.text);
			if (parsed) {
				verified = Boolean(parsed.verified);
				if (parsed.businessName) verifiedName = parsed.businessName.trim().slice(0, 80);
				explanation = (parsed.explanation || '').trim();
			}
		} catch {
			// Fall back cleanly
		}
	}

	if (!verified) {
		return json({
			ok: true,
			verified: false,
			message:
				explanation ||
				'We checked live Google Places & web records and couldn’t independently corroborate this change yet. We’ll keep monitoring this address.'
		});
	}

	// Verified! Update persistent live ledger + aliases, bust brief cache, and log into verified changelog
	const dofYear = body.dofYear || 2025;
	let reconciliation: LiveReconciliation | null = null;

	if (claimType !== 'for_lease') {
		reconciliation = {
			bbl,
			status: claimType,
			businessName:
				verifiedName ||
				(claimType === 'demolished'
					? 'Demolished · New construction'
					: claimType === 'redevelopment'
						? 'Redevelopment site'
						: 'Updated storefront'),
			rating: matchedPlace?.rating ?? null,
			reviewCount: matchedPlace?.reviewCount ?? null,
			primaryType: matchedPlace?.primaryType ?? null,
			source: matchedPlace ? 'google_places' : 'live_web',
			verifiedAt: new Date().toISOString(),
			dofYear
		};
		recordLiveReconciliation(reconciliation);
		for (const a of aliasBbls) {
			recordLiveReconciliation({ ...reconciliation, bbl: a });
		}
	} else {
		clearLiveReconciliation(bbl);
		for (const a of aliasBbls) clearLiveReconciliation(a);
	}

	invalidateBuildingBriefCache(bbl);
	for (const a of aliasBbls) invalidateBuildingBriefCache(a);

	recordVerifiedChange({
		bbl,
		address: body.address || `BBL ${bbl}`,
		borough: body.borough || 'NYC',
		href: body.href || '/',
		kind: claimType,
		label:
			verifiedName ||
			(claimType === 'for_lease'
				? 'Active commercial listing'
				: claimType === 'demolished'
					? 'Demolished'
					: claimType === 'redevelopment'
						? 'Redevelopment site'
						: 'Status updated'),
		note: explanation || note || 'Verified via live check',
		source: 'local_tip_verified'
	});

	return json({
		ok: true,
		verified: true,
		message: explanation || 'Verified against live records — page updated.',
		liveReconciliation: reconciliation
	});
};
