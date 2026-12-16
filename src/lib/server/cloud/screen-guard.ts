import { REVIEW_HEADER } from '../../fleetreview';
import { screenRefusal } from '../../tv';
import { viaRelay } from './remote';

/**
 * Wheelhouse's own check on a TV's relay session (wheelhouse-cloud
 * docs/screens.md), behind the gateway's and the connector's: a request the
 * connector stamped with a screen reaches only the screen grant (the TV's
 * page and its routes, the app's built files, the TV's API), and a screen
 * header on a request that did not come through the relay is refused, since
 * nothing but the connector sets it. Writes still need the served origin and
 * the session token, as any write does.
 */
export function refuseScreen(request: Request, url: URL): string | null {
	if (!viaRelay(request)) return 'That header is the connector’s.';
	if (request.headers.has(REVIEW_HEADER)) return 'A TV is not a fleet review.';
	return screenRefusal(0, request.method.toUpperCase(), url.pathname + url.search, false);
}
