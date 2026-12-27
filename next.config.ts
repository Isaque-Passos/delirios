import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingExcludes: {
    "/**": [
      ".embedded-pg/**/*",
      "legacy-static/**/*",
      "uploads/**/*",
      "node_modules/@embedded-postgres/**/*",
      "node_modules/embedded-postgres/**/*",
      "node_modules/@playwright/**/*",
      "node_modules/playwright/**/*",
    ],
  },
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          // Força HTTPS por 2 anos depois da primeira visita.
          { key: "Strict-Transport-Security", value: "max-age=63072000" },
          // Política mínima que não quebra o Next.js: ninguém pode colocar o site dentro de
          // um iframe, injetar <base>, plugins (<object>) ou mandar formulários para fora.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
