import type { Metadata } from 'next';
import './globals.css';
import { ToasterProvider } from '@/components/providers/ToasterProvider';
import { SITE_CONFIG, BRAND } from '@/lib/constants';

export const metadata: Metadata = {
  title: {
    default: `${SITE_CONFIG.name} | Practical Engineering & Technical Training`,
    template: `%s | ${SITE_CONFIG.name}`,
  },
  description: SITE_CONFIG.description,
  metadataBase: new URL(SITE_CONFIG.url),
  icons: {
    // No public/favicon.ico exists in the repo; the JP mark (blue square
    // with white "JP") is hosted in the public site-assets bucket.
    icon: BRAND.favicon,
  },
  openGraph: {
    type: 'website',
    locale: 'en_NG',
    url: SITE_CONFIG.url,
    siteName: SITE_CONFIG.name,
    title: SITE_CONFIG.name,
    description: SITE_CONFIG.description,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-background font-sans text-foreground antialiased">
        {children}
        <ToasterProvider />
      </body>
    </html>
  );
}
