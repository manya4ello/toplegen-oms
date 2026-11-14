import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const MANIFEST_FILE = "scripts/help-index-sources.json";
const INDEX_IMPLEMENTATION_FILES = [
  MANIFEST_FILE,
  "scripts/help-index-contract.mjs",
  "scripts/build-help-index.ts",
];

function normalizeRelativePath(value) {
  const normalized = value.replaceAll("\\", "/");
  if (
    !normalized ||
    isAbsolute(normalized) ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new Error(`Invalid help-index source path: ${value}`);
  }
  return normalized;
}

export function loadHelpIndexSources(repoRoot) {
  const manifestPath = resolve(repoRoot, MANIFEST_FILE);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Cannot read ${MANIFEST_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${MANIFEST_FILE} must contain a non-empty source list`);
  }

  const seen = new Set();
  return parsed.map((entry, index) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.file !== "string" ||
      typeof entry.lang !== "string" ||
      !Number.isInteger(entry.weight) ||
      entry.weight < 1
    ) {
      throw new Error(`Invalid help-index source at position ${index}`);
    }

    const file = normalizeRelativePath(entry.file);
    if (seen.has(file)) {
      throw new Error(`Duplicate help-index source: ${file}`);
    }
    seen.add(file);
    if (!existsSync(resolve(repoRoot, file))) {
      throw new Error(`Required help-index source is missing: ${file}`);
    }
    return { file, lang: entry.lang, weight: entry.weight };
  });
}

export function listHelpIndexContractFiles(repoRoot) {
  const sources = loadHelpIndexSources(repoRoot).map(({ file }) => file);
  return [...new Set([...INDEX_IMPLEMENTATION_FILES, ...sources])].sort();
}

export function computeHelpSourceFingerprint(repoRoot) {
  const hash = createHash("sha256");
  hash.update("toplegen-help-index-contract-v1\0");

  for (const file of listHelpIndexContractFiles(repoRoot)) {
    const content = readFileSync(resolve(repoRoot, file));
    hash.update(file);
    hash.update("\0");
    hash.update(String(content.byteLength));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }

  return `sha256:${hash.digest("hex")}`;
}
