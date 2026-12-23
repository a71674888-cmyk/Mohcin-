// Zips this bot's own code (never .env or data) so it can run elsewhere.
import { readFileSync } from "node:fs";
import { zipSync } from "fflate";

export const SOURCE_FILES = [
  "index.js", "bot.js", "accounts.js", "settings.js", "llm.js", "projects.js", "source.js",
  "bot.test.js", "package.json", "package-lock.json", "Dockerfile", ".dockerignore", ".gitignore", ".env.example", "README.md",
];

export const sourceZip = () =>
  Buffer.from(zipSync(Object.fromEntries(SOURCE_FILES.map((f) => [f, readFileSync(new URL(f, import.meta.url))]))));
