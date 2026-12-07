import { BRAND } from '@/lib/constants';

/**
 * The JP Smart Solutions logo (blue square with white "JP" + blue
 * "Smart Solutions Ltd" text). The source image has a white background,
 * so on dark surfaces (footer, admin sidebar) wrap it in a white rounded
 * container via the `onDark` prop — otherwise it would show as a bare
 * white rectangle. Uses a plain <img> (the URL is remote; next/image
 * would need remotePatterns config, and course images already use plain
 * <img> for remote URLs). Serves the 2x file on retina displays.
 */
export function BrandLogo({
  className = 'h-10',
  onDark = false,
}: {
  className?: string;
  onDark?: boolean;
}) {
  const img = (
    <img
      src={BRAND.logo}
      srcSet={`${BRAND.logo} 1x, ${BRAND.logo2x} 2x`}
      alt="JP Smart Solutions Ltd"
      className={`${className} w-auto`}
    />
  );

  if (onDark) {
    return (
      <span className="inline-flex items-center rounded-xl bg-white px-2.5 py-1.5 shadow-md">
        {img}
      </span>
    );
  }

  return img;
}
