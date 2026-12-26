/** @type {import('next').NextConfig} */
// Use subpath only when building for GitHub Pages; Vercel serves from root "/"
const isGitHubPages = process.env.GITHUB_ACTIONS === "true";
const nextConfig = {
  output: "export",
  basePath: isGitHubPages ? "/-AntiThefBase" : "",
  assetPrefix: isGitHubPages ? "/-AntiThefBase/" : undefined,
  images: {
    unoptimized: true,
  },
  trailingSlash: true,
};

module.exports = nextConfig;
