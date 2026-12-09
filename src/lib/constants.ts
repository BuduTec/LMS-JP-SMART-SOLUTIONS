// NOTE (audit, 7 Dec 2026): the dead SEEDED_COURSES list and its
// buildDefaultModules helper were deleted here. They were referenced
// nowhere (the seeded fallbacks were removed in PR #9) and carried fake
// NGN prices and status 'published' — if they were ever re-enabled by
// mistake they would show fake courses. Do not re-add seeded courses.

export const SITE_CONFIG = {
  name: 'JP Smart Solutions Academy',
  companyName: 'JP SMART SOLUTIONS LTD',
  description: 'Premier engineering and technical training academy specializing in ETAP, Power System Analysis & Protection, and Solar PV Systems.',
  url: process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com',
  ogImage: '/og-image.jpg',
  contact: {
    phone: '+234 906 737 4854',
    phoneRaw: '+2349067374854',
    whatsapp: '2349067374854',
    whatsappLink: 'https://wa.me/2349067374854',
    email: 'info@jpsmartsolutions.com',
    supportEmail: 'support@jpsmartsolutions.com',
    address: 'Rumuruji Street, Rumuodara, Port Harcourt, Rivers State, Nigeria',
    workingHours: 'Mon - Fri: 8:00 AM - 5:00 PM (WAT)',
  },
  socials: {
    linkedin: 'https://www.linkedin.com/company/jp-smart-solutions',
    facebook: 'https://facebook.com/jpsmartsolutions',
    twitter: 'https://twitter.com/jpsmartsol',
  },
  brand: {
    jpblue: '#0B63CE',
    jpdark: '#071525',
    jpmuted: '#607086',
    jplight: '#F3F7FC',
    jpcyan: '#14B8D4',
  },
  currency: 'NGN',
  defaultCountry: 'NG',
} as const;

export const BRAND = {
  // JP Smart Solutions logo + favicon, hosted in the public "site-assets"
  // Supabase Storage bucket (migration 20261207000002). The logo is the
  // real JP mark taken from JP's Green Friday flyer (Dec 2026) — blue
  // square with white "JP" + "Smart Solutions Ltd" text.
  // The files are fixed brand assets uploaded once by an operator; they
  // are NOT user-uploaded content, so they do not go through the
  // course-images bucket. Use the 2x files for crisp rendering on
  // retina displays.
  //
  // Variants (Dec 2026): the original jp-logo.png is opaque RGB with a
  // white background baked in, so it reads as a stuck-on box on any
  // surface that is not white. Two transparent variants were built from
  // it (same art, no redesign):
  //  - logoTransparent: blue wordmark on transparent — for light surfaces.
  //  - logoDark: white wordmark on transparent — for dark surfaces
  //    (footer, admin sidebar). No white pill wrapper needed anymore.
  logo: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-logo.png',
  logo2x: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-logo@2x.png',
  logoTransparent: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-logo-transparent.png',
  logoTransparent2x: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-logo-transparent@2x.png',
  logoDark: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-logo-dark.png',
  logoDark2x: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-logo-dark@2x.png',
  favicon: 'https://wloxgtyqwktyksgqiitu.supabase.co/storage/v1/object/public/site-assets/jp-favicon.png',
} as const;

export const COURSE_DIFFICULTIES = [
  { value: 'beginner', label: 'Beginner' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
] as const;

export const COURSE_CATEGORIES = [
  { name: 'ETAP & Power Systems', slug: 'etap-power-systems' },
  { name: 'ETAP', slug: 'etap' },
  { name: 'Power Systems', slug: 'power-systems' },
  { name: 'Protection', slug: 'protection' },
  { name: 'Solar PV', slug: 'solar-pv' },
] as const;
