import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev server is started on localhost, so requests coming from the public
  // hostname (e.g. the HMR websocket and /_next dev endpoints) are treated as
  // cross-origin. Allow the hostname the app is actually browsed from in dev.
  allowedDevOrigins: ["crm.recman.com"],

  // Nodemailer builds its transports by requiring the file named in the options, and
  // `./lib/mail-composer` is a real CommonJS path inside the package. Bundling it makes
  // Turbopack rewrite those requires, which turns a working `sendMail` into a missing
  // module at runtime, so the package is loaded from node_modules instead. It stays
  // server-side only: `lib/mail-send.ts` imports it under `server-only`.
  serverExternalPackages: ["nodemailer"],

  experimental: {
    serverActions: {
      // Uploaded documents are sent through a Server Action, so the default 1 MB body
      // limit has to cover the 25 MB a document may be (see `lib/document-file.ts`,
      // which enforces the same number server-side). A dedicated POST route would keep
      // forms at 1 MB, but costs a second set of session and scope checks; one global
      // limit is the smaller surface.
      //
      // One megabyte of headroom over the 25 MB rule is deliberate: this limit counts the
      // *raw* multipart body — the boundaries, the part headers and the text fields — so
      // a file of exactly 25 MB would otherwise be refused here, with a framework 413,
      // before `lib/document-actions.ts` could answer with a readable message.
      bodySizeLimit: '26mb',

      // The reverse proxy in front of the app forwards Host/X-Forwarded-Host as
      // 127.0.0.1:3000 instead of preserving crm.recman.com, which makes Next's
      // Server Action CSRF check abort every action with
      // "Invalid Server Actions request". Allow-listing the public hostname
      // keeps forms working even when the proxy rewrites the host.
      allowedOrigins: ["crm.recman.com"],
    },

    // The second limit an upload has to pass, and the one that fails quietly: when
    // `proxy.ts` runs, Next tees the request body so both the proxy and the route can read
    // it, and cuts *both* copies off at this size (10 MB by default) — the action then
    // receives a truncated multipart body and reports a parse error instead of a clean
    // refusal. It must therefore be at least as large as `bodySizeLimit` above. This is the
    // Next 16 name for what used to be `middlewareClientMaxBodySize`.
    proxyClientMaxBodySize: '26mb',
  },
};

export default nextConfig;
