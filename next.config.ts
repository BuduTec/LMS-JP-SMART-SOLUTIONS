import type { NextConfig } from 'next';

// Content-Security-Policy lives in src/lib/supabase/middleware.ts (security
// fix, 11 Dec 2026): the nonce is per-request, so a static header in this
// file cannot carry it. The other security headers stay here.
// - No X-Frame-Options header: framing is controlled by `frame-ancestors
//   'self'` in the CSP instead (one consistent mechanism, no conflicts).

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Do not advertise the framework (pen test PT-4): removes `X-Powered-By: Next.js`.
  poweredByHeader: false,
  // Type errors fail the build (audit fix, 7 Dec 2026): the 71 type
  // errors found in the 7 Dec audit were fixed, so the build no longer
  // ignores them. If a type error appears, fix it rather than
  // re-adding typescript.ignoreBuildErrors.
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
        ],
      },
      {
        source: '/(admin|instructor|student|checkout|mfa|account)/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store, no-cache, must-revalidate' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        source: '/(login|register|forgot-password|reset-password|verify-email|confirm)',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store, no-cache, must-revalidate' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        source: '/api/:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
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
