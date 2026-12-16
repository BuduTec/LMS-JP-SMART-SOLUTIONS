'use client';

/**
 * Fires one PII-safe analytics event (e.g. view_item on a course page).
 *
 * Ordering and consent rules:
 * - Never fires before consent is ready. This component mounts before
 *   GtmConsent's effect runs, so checking the consent cookie alone
 *   would queue a returning visitor's event in the dataLayer *before*
 *   the Consent Mode defaults/update. Instead it waits for the
 *   consent-ready signal (or finds it already set on SPA navigation).
 * - A visitor who accepts on this very page still gets the event:
 *   the consent-ready listener fires it after acceptance. Events are
 *   never queued pre-consent to be replayed — the push happens only
 *   once consent exists.
 * - The push is deferred to a microtask so the page_view for the same
 *   navigation (pushed by GtmConsent, whose effect runs after this
 *   component's) lands in the dataLayer first.
 * - Parameters pass the allowlist in src/lib/analytics.ts, so no
 *   personal data can travel even if a caller passes it by mistake.
 */

import { useEffect, useRef } from 'react';
import {
  CONSENT_GRANTED_EVENT,
  isAnalyticsConsentReady,
  pushAnalyticsEvent,
  readConsentChoice,
  type AnalyticsParams,
} from '@/lib/analytics';

export function AnalyticsEvent({
  event,
  params,
}: {
  event: string;
  params: AnalyticsParams;
}) {
  const fired = useRef<string | null>(null);
  const paramsKey = JSON.stringify(params);

  useEffect(() => {
    const key = `${event}:${paramsKey}:${window.location.pathname}`;
    if (fired.current === key) return;
    let cancelled = false;

    const fire = () => {
      if (cancelled || fired.current === key) return;
      if (readConsentChoice() !== 'granted') return;
      if (!isAnalyticsConsentReady()) return;
      fired.current = key;
      queueMicrotask(() => {
        if (!cancelled) {
          pushAnalyticsEvent(event, JSON.parse(paramsKey) as AnalyticsParams);
        }
      });
    };

    fire();
    window.addEventListener(CONSENT_GRANTED_EVENT, fire);
    return () => {
      cancelled = true;
      window.removeEventListener(CONSENT_GRANTED_EVENT, fire);
    };
  }, [event, paramsKey]);

  return null;
}
