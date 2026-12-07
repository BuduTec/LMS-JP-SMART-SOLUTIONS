import type { NextConfig } from 'next';

// Content-Security-Policy (pen test PT-4, fixed 4 Dec 2026).
// Hosts the app actually loads, verified from the code — add a host here
// BEFORE introducing any new third-party embed, font, or script:
// - Supabase (API/Auth/Storage): wloxgtyqwktyksgqiitu.supabase.co
// - Paystack inline checkout: js.paystack.co (script), checkout.paystack.com
//   (payment iframe), api.paystack.co (gateway API)
// - Cloudflare Stream player: iframe.videodelivery.net (frame),
//   videodelivery.net / *.cloudflarestream.com (media/posters)
// - Images: images.unsplash.com (default course art), Supabase storage,
//   plus admin-controlled image_url / avatar_url values, which can point at
//   any HTTPS host — hence `https:` on img-src (images cannot execute code).
// - script-src keeps 'unsafe-inline' because Next.js inlines its RSC/flight
//   data in <script> tags and course pages inline JSON-LD; without it the
//   app does not hydrate. A nonce-based CSP is the follow-up hardening step.
// - No X-Frame-Options header: framing is controlled by `frame-ancestors
//   'self'` in this CSP instead (one consistent mechanism, no conflicts).
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://js.paystack.co",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://wloxgtyqwktyksgqiitu.supabase.co https://api.paystack.co",
  "frame-src 'self' https://iframe.videodelivery.net https://checkout.paystack.com",
  "media-src 'self' https://videodelivery.net https://*.cloudflarestream.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  'upgrade-insecure-requests',
].join('; ');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Do not advertise the framework (pen test PT-4): removes `X-Powered-By: Next.js`.
  poweredByHeader: false,
  // Type errors fail the build (audit fix, 7 Dec 2026): the 71 type
  // errors found in the 7 Dec audit were fixed, so the build no longer
  // ignores them. If a type error appears, fix it rather than
  // re-adding typescript.ignoreBuildErrors.
  eslint: {
    // Allows production build to succeed without ESLint config halting compilation
    ignoreDuringBuilds: true,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'wloxgtyqwktyksgqiitu.supabase.co',
      },
      {
        protocol: 'https',
        hostname: '*.cloudflarestream.com',
      },
      {
        protocol: 'https',
        hostname: 'videodelivery.net',
      },
    ],
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains',
          },
          {
            key: 'Content-Security-Policy',
            value: contentSecurityPolicy,
          },
        ],
      },
      {
        source: '/api/video/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-store, no-cache, must-revalidate',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
