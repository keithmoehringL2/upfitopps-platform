/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Pin the workspace root to this project so Turbopack doesn't walk up into
  // the home directory looking for a lockfile.
  turbopack: {
    root: import.meta.dirname,
  },
  experimental: {
    // VIO workbook uploads go through a Server Action as base64 (a 7.7 MB xlsx
    // is ~10 MB encoded), so lift the default 1 MB Server Action body cap.
    serverActions: {
      bodySizeLimit: "50mb",
    },
  },
};

export default nextConfig;
