import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  experimental: {
    cpus: 2,
    // Every /api/proxy request passes through middleware, and Next keeps only
    // the first 10 MB of a body there: a larger upload reaches the API cut
    // short. The API accepts files up to 25 MB, so the web tier has to let a
    // 25 MB file and its multipart envelope through (FEAT-143).
    proxyClientMaxBodySize: "26mb",
  },
  async headers() {
    return [
      {
        // The OAuth consent screen must never render inside another site's
        // frame: a hidden frame could trick a signed-in person into pressing
        // «Allow» (clickjacking, #35). Both headers for older browsers.
        source: "/oauth/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
