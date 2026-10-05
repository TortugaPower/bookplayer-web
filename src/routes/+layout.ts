// Single-page app: no server rendering, no prerendering. The static adapter's
// fallback page serves every route, both on S3 and inside Tauri.
export const ssr = false;
export const prerender = false;
export const trailingSlash = 'never';
