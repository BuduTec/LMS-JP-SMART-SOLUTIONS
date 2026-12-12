import { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/student', '/admin', '/instructor', '/login', '/api', '/checkout', '/mfa', '/account', '/register', '/forgot-password', '/reset-password'],
    },
    sitemap: 'https://academy.jpsmartsolutions.com/sitemap.xml',
  };
}
