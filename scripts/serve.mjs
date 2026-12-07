import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 3000;

export const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".gif": "image/gif",
};

const COMMON_HEADERS = {
  "Cache-Control": "no-store",
};

export function resolveSafePath(rawUrl, rootDir = REPO_ROOT) {
  const rawPathname = (rawUrl || "/").split("?")[0].split("#")[0];
  let decodedPathname;
  try {
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    return { status: 400, error: "Bad Request" };
  }

  if (decodedPathname.includes("\0") || decodedPathname.includes("\\")) {
    return { status: 403, error: "Forbidden" };
  }

  const normalizedRoot = path.resolve(rootDir);
  const relativeRequestPath =
    decodedPathname === "/"
      ? "index.html"
      : decodedPathname.replace(/^\/+/, "");
  const resolvedPath = path.resolve(normalizedRoot, relativeRequestPath);
  const relativeFromRoot = path.relative(normalizedRoot, resolvedPath);

  if (relativeFromRoot.startsWith("..") || path.isAbsolute(relativeFromRoot)) {
    return { status: 403, error: "Forbidden" };
  }

  return { status: 200, filePath: resolvedPath };
}

export function createStaticServer(rootDir = REPO_ROOT) {
  const normalizedRoot = path.resolve(rootDir);

  return http.createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        ...COMMON_HEADERS,
        Allow: "GET, HEAD",
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("Method Not Allowed");
      return;
    }

    const resolution = resolveSafePath(req.url, normalizedRoot);
    if (resolution.status !== 200) {
      res.writeHead(resolution.status, {
        ...COMMON_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end(resolution.error);
      return;
    }

    try {
      let targetPath = resolution.filePath;
      const stat = await fs.stat(targetPath);
      if (stat.isDirectory()) {
        targetPath = path.join(targetPath, "index.html");
      }

      const [realRoot, realTarget] = await Promise.all([
        fs.realpath(normalizedRoot),
        fs.realpath(targetPath),
      ]);
      const realRelative = path.relative(realRoot, realTarget);
      if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
        res.writeHead(403, {
          ...COMMON_HEADERS,
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end("Forbidden");
        return;
      }

      const content = await fs.readFile(realTarget);
      const ext = path.extname(realTarget).toLowerCase();
      res.writeHead(200, {
        ...COMMON_HEADERS,
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      res.end(content);
    } catch {
      res.writeHead(404, {
        ...COMMON_HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("Not Found");
    }
  });
}

function listenOnPort(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      resolve({
        server,
        host,
        port: address.port,
        url: `http://${host}:${address.port}`,
      });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

export async function startServer({
  rootDir = REPO_ROOT,
  host = DEFAULT_HOST,
  port,
} = {}) {
  const hasExplicitPort = port !== undefined && port !== null && port !== "";
  const requestedPort = hasExplicitPort ? Number(port) : DEFAULT_PORT;

  if (
    !Number.isInteger(requestedPort) ||
    requestedPort < 0 ||
    requestedPort > 65535
  ) {
    throw new RangeError(
      `Invalid PORT value "${port}". Expected an integer between 0 and 65535.`,
    );
  }

  const server = createStaticServer(rootDir);

  try {
    return await listenOnPort(server, requestedPort, host);
  } catch (error) {
    if (!hasExplicitPort && error?.code === "EADDRINUSE") {
      return await listenOnPort(server, 0, host);
    }
    throw error;
  }
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  startServer({ port: process.env.PORT })
    .then(({ url }) => {
      console.log(`Curriculum hub running at ${url}`);
    })
    .catch((error) => {
      console.error(`Failed to start local server: ${error.message}`);
      process.exitCode = 1;
    });
}
