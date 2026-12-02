import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { pathToFileURL } from "node:url";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
};

export async function createWebHandler({
  root = "output/mobile-preview",
} = {}) {
  const directory = resolve(root);
  const index = resolve(directory, "index.html");
  if (!(await stat(index)).isFile()) throw new Error("Missing web export");

  return async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("Cache-Control", "no-cache");
    if (!["GET", "HEAD"].includes(request.method)) {
      response.setHeader("Allow", "GET, HEAD");
      response.writeHead(405).end("Method not allowed");
      return;
    }
    try {
      const pathname = decodeURIComponent(
        new URL(request.url, "http://localhost").pathname,
      );
      const file = resolve(directory, "." + pathname);
      if (file !== directory && !file.startsWith(directory + sep)) {
        response.writeHead(403).end("Forbidden");
        return;
      }
      // Only application navigation falls back to the SPA. Missing scripts,
      // icons, service workers and API paths must remain real 404 responses.
      const appRoute =
        !extname(pathname) &&
        (pathname === "/" ||
          pathname === "/app" ||
          pathname.startsWith("/app/") ||
          ["/broker", "/explore"].includes(pathname));
      const candidates = [file];
      if (appRoute) candidates.push(index);
      for (const candidate of candidates) {
        try {
          if (!(await stat(candidate)).isFile()) continue;
          const body = await readFile(candidate);
          response.writeHead(200, {
            "Content-Type":
              types[extname(candidate)] || "application/octet-stream",
            "Content-Length": body.length,
            "Cache-Control":
              candidate !== index && pathname.startsWith("/_expo/static/")
                ? "public, max-age=31536000, immutable"
                : "no-cache",
          });
          response.end(request.method === "HEAD" ? undefined : body);
          return;
        } catch (error) {
          if (!["ENOENT", "ENOTDIR"].includes(error.code)) throw error;
        }
      }
      response.writeHead(404).end("Not found");
    } catch (error) {
      response
        .writeHead(error instanceof URIError ? 400 : 500)
        .end(
          error instanceof URIError
            ? "Invalid request"
            : "Unable to serve page",
        );
    }
  };
}

export async function createWebServer(options) {
  return createServer(await createWebHandler(options));
}

export async function startWebServer({
  host = process.env.WEB_HOST || "0.0.0.0",
  port = Number(process.env.PORT || 8080),
  root,
} = {}) {
  const server = await createWebServer({ root });
  server.listen(port, host, () => {
    console.log(`AGM Trader web listening on ${host}:${server.address().port}`);
  });
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await startWebServer();
}
