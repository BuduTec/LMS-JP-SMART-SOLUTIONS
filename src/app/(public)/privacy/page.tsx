import React from 'react';
import { SITE_CONFIG } from '@/lib/constants';
import { isAnalyticsEnabled } from '@/lib/analytics';

export const metadata = {
  title: 'Privacy Policy | JP Smart Solutions Academy',
  description: 'Privacy Policy and data protection practices compliant with the Nigeria Data Protection Act (NDPA) and NDPR.',
};

export default function PrivacyPage() {
  return (
    <div className="py-12">
      <div className="container-jp max-w-4xl space-y-8">
        <div>
          <div className="eyebrow">Legal & Compliance</div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-jpdark tracking-tight mt-2">
            Privacy Policy
          </h1>
          <p className="text-xs text-jpmuted mt-1">
            Effective Date: November 2026 • Compliant with NDPA 2023 & NDPR
          </p>
        </div>

        <div className="card-jp p-8 sm:p-10 text-sm text-jpdark/80 space-y-6 leading-relaxed">
          <section className="space-y-2">
            <h2 className="text-base font-bold text-jpdark">1. Overview</h2>
            <p>
              JP SMART SOLUTIONS LTD (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) is committed to protecting your privacy. This Privacy Policy outlines our procedures concerning the collection, usage, and safeguarding of personal information obtained through our online Learning Management System ({SITE_CONFIG.url}).
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-bold text-jpdark">2. Information We Collect</h2>
            <ul className="list-disc pl-5 space-y-1">
              <li><strong>Account Data:</strong> Full name, email address, phone number, and password hashes.</li>
              <li><strong>Billing & Payment Data:</strong> Transaction references, currency, and amount. Note: We do NOT store complete credit/debit card numbers; payment data is securely tokenized and handled directly by Paystack.</li>
              <li><strong>Learning Activity:</strong> Lesson completions, quiz answers, test scores, and video playback timestamps.</li>
              <li><strong>Device & Access Logs:</strong> IP address, browser type, and video access records for anti-piracy validation.</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-bold text-jpdark">3. Purpose of Processing</h2>
            <p>
              We process your data to administer your account, deliver video and curriculum content, record your academic progress, issue credentials, and prevent unauthorized distribution of proprietary engineering tutorials.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base font-bold text-jpdark">4. Data Security</h2>
            <p>
              All traffic between your browser and our servers is encrypted using modern TLS encryption. Video assets are served via signed, short-lived tokens, and customer data is partitioned using database Row Level Security (RLS).
            </p>
          </section>

          {/*
            DRAFT copy for GTM Phase 1 — requires Jesse Ekwe's approval
            before NEXT_PUBLIC_GTM_ID is set in production. The section
            renders only when analytics are enabled, so the policy never
            describes cookies that are not actually in use. Every claim
            below matches the implementation in src/lib/analytics.ts and
            src/components/analytics/GtmConsent.tsx; if either changes,
            update this copy in the same change.
          */}
          {isAnalyticsEnabled() && (
            <section className="space-y-2" id="cookies">
              <h2 className="text-base font-bold text-jpdark">5. Cookies &amp; Analytics</h2>
              <p>
                <strong>Essential cookies</strong> are required to sign you in,
                keep your session secure and remember your cookie choice. They
                are always on because the Academy cannot function without them.
              </p>
              <p>
                <strong>Analytics cookies</strong> are optional and off by
                default. Only after you click &quot;Accept&quot; on our cookie
                banner — including on an earlier visit, until your choice
                expires or you withdraw it — do we load Google Tag Manager and
                Google Analytics (provided by Google) on our public pages,
                such as the home page, course list and course pages, to
                understand which courses people view. Analytics never runs on
                student, lesson, checkout, account, admin, sign-in or
                certificate-verification pages.
              </p>
              <p>
                When analytics runs, Google receives your IP address, device
                and browser information, the public page visited and a random
                cookie identifier that distinguishes browsers, and may derive
                an approximate location from your IP address. On course pages
                the event also includes the course identifier, its price and
                currency. We do not send Google your name, email address,
                phone number, password, payment reference or anything you
                type into a form, and page addresses are stripped of query
                strings before they are sent. We do not use advertising or
                remarketing cookies, and we do not sell personal data.
              </p>
              <p>
                Because Google is our analytics processor, analytics data may
                be processed on Google servers outside Nigeria. Your cookie
                choice is stored for 180 days, after which we will ask again.
                You can change or withdraw your consent at any time using the
                &quot;Cookie Settings&quot; link in the footer of our public
                pages; withdrawing consent stops analytics from that point
                and deletes the analytics cookies from your browser, but it
                does not delete analytics data already collected — contact us
                below to exercise your data rights over that data. Rejecting
                analytics does not affect your access to any course or
                feature.
              </p>
            </section>
          )}

          <section className="space-y-2">
            <h2 className="text-base font-bold text-jpdark">
              {isAnalyticsEnabled() ? '6' : '5'}. Contact Us
            </h2>
            <p>
              If you have any questions or data access requests under the Nigeria Data Protection Act, please contact our Data Protection Officer at: <strong>{SITE_CONFIG.contact.email}</strong> or visit our office at {SITE_CONFIG.contact.address}.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
