import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/app/lib/auth";
import { BASE_PATH } from "@/app/lib/base-path";

export const dynamic = "force-dynamic";

const handlers = toNextJsHandler(auth);

// Better Auth matches `basePath` (`${BASE_PATH}/api/auth`) against the request's path, but Next
// hands a route handler the URL with the base path already stripped. Put it back; a no-op when absent.
const withBasePath = (handler: (request: Request) => Promise<Response>) => (request: Request) => {
  const url = new URL(request.url);
  if (!BASE_PATH || url.pathname.startsWith(`${BASE_PATH}/`)) return handler(request);
  url.pathname = `${BASE_PATH}${url.pathname}`;
  return handler(new Request(url, request));
};

export const GET = withBasePath(handlers.GET);
export const POST = withBasePath(handlers.POST);
export const PATCH = withBasePath(handlers.PATCH);
export const PUT = withBasePath(handlers.PUT);
export const DELETE = withBasePath(handlers.DELETE);
