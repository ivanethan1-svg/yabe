import type { NextConfig } from "next";

// Cache Components is off on purpose: almost every Yabe page depends on who is
// signed in and on live listings, so plain request-time rendering is simpler.
const nextConfig: NextConfig = {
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
