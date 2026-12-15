import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { currentPreviewPorts } from '$lib/server/runtime';
import { reviewGrants } from '$lib/server/cloud/review-guard';
import type { RequestHandler } from './$types';

/**
 * The loopback ports Wheelhouse reports as previews, which Wheelhouse Cloud's connector may
 * relay to, and the fleet reviews open now (lib/fleetreview.ts): what each review's relay
 * sessions may reach, and for whom.
 */
export const GET: RequestHandler = async () =>
	json(
		{
			ports: await currentPreviewPorts(),
			reviews: await reviewGrants().catch(() => [])
		},
		{ headers: NO_STORE }
	);
