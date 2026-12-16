import { PublicHeader } from '@/components/layout/PublicHeader';
import { PublicFooter } from '@/components/layout/PublicFooter';
import { GtmConsent } from '@/components/analytics/GtmConsent';
import { isAnalyticsEnabled } from '@/lib/analytics';

export default function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen flex flex-col bg-jplight/40">
      <PublicHeader />
      <main className="flex-1">{children}</main>
      <PublicFooter />
      {/* GTM Phase 1: mounted only in the public route group, and only
          when NEXT_PUBLIC_GTM_ID is set. Admin/student/checkout/auth
          layouts never render this. See docs/gtm-phase1.md. */}
      {isAnalyticsEnabled() && <GtmConsent />}
    </div>
  );
}
