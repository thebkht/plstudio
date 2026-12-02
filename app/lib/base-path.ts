/** Sub-path the app is served under (`/plstudio`), or "" at the root. Inlined at build time, and read at runtime by `server.ts`. */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");

/** Prefixes a root-relative path. `<Link>`, `router.*` and `redirect()` add it themselves; raw `fetch`, `<a>` and built URLs do not. */
export const withBase = (path: string) => `${BASE_PATH}${path}`;
