import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".idea",
  ".cache",
  "coverage",
  "dist",
]);
const TEXT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".html",
  ".css",
  ".json",
  ".yml",
  ".yaml",
  ".md",
]);
const PARSEABLE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".html",
  ".css",
  ".json",
  ".yml",
  ".yaml",
]);
const CONFLICT_MARKER_RE = new RegExp("^(<{7}|>{7})(\\s|$)", "m");
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const LINK_TAG_RE = /<link\b[^>]*>/gi;
const ATTR_RE =
  /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const EXTERNAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function parseAttributes(tag) {
  const attrs = new Map();
  for (const match of tag.matchAll(ATTR_RE)) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, value);
  }
  return attrs;
}

function getExerciseVariant(relPath) {
  const segments = relPath.split(path.sep);
  if (segments.includes("begin")) {
    return "begin";
  }
  if (segments.includes("end")) {
    return "end";
  }
  return null;
}

function validateStylesheetLinks(filePath, relPath, content, errors) {
  const stripped = content.replace(HTML_COMMENT_RE, "");
  const htmlVariant = getExerciseVariant(relPath);

  for (const match of stripped.matchAll(LINK_TAG_RE)) {
    const attrs = parseAttributes(match[0]);
    const rel = attrs.get("rel");
    if (!rel || !/\bstylesheet\b/i.test(rel)) {
      continue;
    }

    const href = attrs.get("href")?.trim();
    if (!href) {
      errors.push(`${relPath}: <link rel="stylesheet"> is missing an href.`);
      continue;
    }

    if (EXTERNAL_URL_RE.test(href)) {
      continue;
    }

    const cleanHref = href.split(/[?#]/, 1)[0];
    const resolvedTarget = cleanHref.startsWith("/")
      ? path.resolve(ROOT_DIR, `.${cleanHref}`)
      : path.resolve(path.dirname(filePath), cleanHref);
    const relTarget = path.relative(ROOT_DIR, resolvedTarget);

    if (
      relTarget.startsWith("..") ||
      path.isAbsolute(relTarget) ||
      !existsSync(resolvedTarget) ||
      !statSync(resolvedTarget).isFile()
    ) {
      errors.push(
        `${relPath}: broken stylesheet link "${href}" (resolved path "${relTarget}" does not exist).`,
      );
      continue;
    }

    const targetVariant = getExerciseVariant(relTarget);
    if (htmlVariant && targetVariant && htmlVariant !== targetVariant) {
      errors.push(
        `${relPath}: cross-directory stylesheet link "${href}" references "${targetVariant}/" from "${htmlVariant}/".`,
      );
    }
  }
}

function collectFiles(dir, results = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        collectFiles(path.join(dir, entry.name), results);
      }
      continue;
    }
    if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name))) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results;
}

const files = collectFiles(ROOT_DIR).sort();
const errors = [];

for (const filePath of files) {
  const relPath = path.relative(ROOT_DIR, filePath);
  const ext = path.extname(filePath);
  const content = readFileSync(filePath, "utf8");

  if (CONFLICT_MARKER_RE.test(content)) {
    errors.push(`${relPath}: contains unresolved Git merge conflict markers.`);
  }
  if (content.includes("\r")) {
    errors.push(`${relPath}: contains CRLF (\\r) line endings; expected LF.`);
  }
  if (content.includes("\t")) {
    errors.push(`${relPath}: contains tab characters; expected spaces.`);
  }

  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/[ \t]+$/.test(lines[i])) {
      errors.push(`${relPath}:${i + 1}: contains trailing whitespace.`);
      break;
    }
  }

  if (ext === ".html") {
    validateStylesheetLinks(filePath, relPath, content, errors);
  }

  if (PARSEABLE_EXTENSIONS.has(ext)) {
    try {
      if (path.basename(filePath) === "package-lock.json") {
        JSON.parse(content);
      } else {
        const options = (await prettier.resolveConfig(filePath)) ?? {};
        const isFormatted = await prettier.check(content, {
          ...options,
          filepath: filePath,
        });
        if (!isFormatted) {
          errors.push(
            `${relPath}: is not formatted with Prettier; run "npx prettier --write ${relPath}".`,
          );
        }
      }
    } catch (error) {
      errors.push(`${relPath}: syntax/format parse error:\n${error.message}`);
    }
  }
}

if (errors.length > 0) {
  console.error(
    `Format and structural validation failed (${errors.length} issue(s)):\n\n${errors.join("\n\n")}`,
  );
  process.exit(1);
}

console.log(
  `Format and structural validation passed across ${files.length} file(s).`,
);
