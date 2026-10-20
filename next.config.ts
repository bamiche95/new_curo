import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev server is started on localhost, so requests coming from the public
  // hostname (e.g. the HMR websocket and /_next dev endpoints) are treated as
  // cross-origin. Allow the hostname the app is actually browsed from in dev.
  allowedDevOrigins: ["crm.recman.com"],

  experimental: {
    serverActions: {
      // The reverse proxy in front of the app forwards Host/X-Forwarded-Host as
      // 127.0.0.1:3000 instead of preserving crm.recman.com, which makes Next's
      // Server Action CSRF check abort every action with
      // "Invalid Server Actions request". Allow-listing the public hostname
      // keeps forms working even when the proxy rewrites the host.
      allowedOrigins: ["crm.recman.com"],
    },
  },
};

export default nextConfig;
