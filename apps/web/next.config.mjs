/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  transpilePackages: ['@codela/design', '@codela/shared'],
  poweredByHeader: false,
  // Next 16 blocks dev-only /_next/* requests (incl. the HMR WebSocket) from origins it does not know; 127.0.0.1 and localhost count as different origins.
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  // /api/* passes through proxy.ts, which would otherwise cut request bodies at 10 MB; hosted lesson videos go up to 150 MB
  experimental: { proxyClientMaxBodySize: '160mb' },
  images: { unoptimized: true }, // the image optimizer is not used (tenant logos are plain <img>); keeps that attack surface closed
  async headers() {
    return [
      // Self-hosted web fonts (public/fonts): a file's path carries the face's version, so a file never changes and can be cached for a year
      { source: '/fonts/files/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
      { source: '/fonts/:file', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }] },
      { source: '/:dir(identity|scene)/:file', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }] },
      { source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
      // Conservative CSP subset (does not restrict scripts/styles, so Next.js keeps working): no plugins, no <base> hijack, forms only to self, framing only by self.
      { key: 'Content-Security-Policy', value: "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'" },
      ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }] : []) ] },
    ];
  },
};
