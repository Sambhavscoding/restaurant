import type { NextConfig } from "next";

/**
 * HTTP API calls stay same-origin on Vercel (and locally) via this rewrite.
 * Set API_REWRITE_TARGET in Vercel environment variables to the Render backend URL
 * (e.g. https://restaurant-api-xxxx.onrender.com).
 * WebSockets connect directly to Render using NEXT_PUBLIC_WS_URL and a single-use ticket.
 */
const apiTarget = (
  process.env.API_REWRITE_TARGET ?? "http://127.0.0.1:4000"
).replace(/\/+$/, "");

const nextConfig: NextConfig = {
  transpilePackages: ["@restaurant/shared"],
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${apiTarget}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
