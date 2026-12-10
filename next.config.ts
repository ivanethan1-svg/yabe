import type { NextConfig } from "next";

// Cache Components is off on purpose: almost every Yabe page depends on who is
// signed in and on live listings, so plain request-time rendering is simpler.
const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Basic browser protections on every page. frame-ancestors/X-Frame-Options stop
  // other sites from loading Yabe in a hidden frame to trick clicks on "Pay" or "Confirm".
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
