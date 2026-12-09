import { BRAND } from '@/lib/constants';

/**
 * The JP Smart Solutions logo (blue square with white "JP" +
 * "Smart Solutions Ltd" text). Two transparent variants exist in the
 * site-assets bucket (same art, no redesign):
 *  - light surfaces (default): transparent variant, blue wordmark.
 *  - dark surfaces (footer, admin sidebar): reversed variant via the
 *    `onDark` prop, white wordmark on transparent — no white pill
 *    wrapper needed anymore, so the <img> is returned directly.
 * Uses a plain <img> (the URL is remote; next/image would need
 * remotePatterns config, and course images already use plain <img>
 * for remote URLs). Serves the 2x file on retina displays.
 */
export function BrandLogo({
  className = 'h-10',
  onDark = false,
}: {
  className?: string;
  onDark?: boolean;
}) {
  const src = onDark ? BRAND.logoDark : BRAND.logoTransparent;
  const src2x = onDark ? BRAND.logoDark2x : BRAND.logoTransparent2x;

  return (
    <img
      src={src}
      srcSet={`${src} 1x, ${src2x} 2x`}
      alt="JP Smart Solutions Ltd"
      className={`${className} w-auto`}
    />
  );
}
