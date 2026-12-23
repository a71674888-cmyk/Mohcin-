// Projects the AI writes: saving, zipping and running them.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { zipSync } from "fflate";

export const BUILD_PROMPT = `You are an expert software developer. Produce a complete, working project.
Output every file in exactly this format, with no Markdown fences:
=== FILE: relative/path ===
file content
=== END ===
Include a README.md in the user's language with run instructions.
For Telegram bots, unless another language is requested: Node.js ESM with grammy, entry file index.js,
a package.json, long polling, token read from process.env.TELEGRAM_BOT_TOKEN. Never hardcode secrets.
After the files, add two or three short sentences in the user's language describing the result.`;

export const validName = (name) => /^[a-z0-9][a-z0-9_-]{0,29}$/i.test(name);

export function parseFiles(text) {
  const files = {};
  const rest = text.replace(/^=== FILE: (.+?) ===\r?\n([\s\S]*?)^=== END ===[ \t]*$/gm, (_, path, body) => {
    const clean = path.trim();
    const parts = clean.split(/[/\\]/);
    if (clean && !parts.some((p) => p === "" || p === "." || p === ".." || p === "node_modules"))
      files[clean] = body;
    return "";
  });
  return { files, summary: rest.trim() };
}

export function createProjects(dir) {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });
  const running = new Map();
  const pathOf = (name) => join(root, name);
  const metaFile = join(root, ".meta.json");
  const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, "utf8")) : {};
  const saveMeta = () => writeFileSync(metaFile, JSON.stringify(meta), { mode: 0o600 });

  const read = (name, base = pathOf(name), prefix = "") => {
    const out = {};
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (["node_modules", ".home", "package-lock.json"].includes(entry.name)) continue;
      const rel = prefix + entry.name;
      if (entry.isDirectory()) Object.assign(out, read(name, join(base, entry.name), rel + "/"));
      else if (entry.isFile()) out[rel] = readFileSync(join(base, entry.name));
    }
    return out;
  };

  function stop(name, keepToken = false) {
    const child = running.get(name);
    running.delete(name);
    if (!keepToken && meta[name]) {
      delete meta[name];
      saveMeta();
    }
    child?.kill("SIGKILL");
    return Boolean(child);
  }

  const exec = (cmd, args, options) =>
    new Promise((done, fail) => {
      const child = spawn(cmd, args, options);
      let log = "";
      child.stdout.on("data", (d) => (log = (log + d).slice(-1500)));
      child.stderr.on("data", (d) => (log = (log + d).slice(-1500)));
      child.on("error", fail);
      child.on("close", (code) => (code === 0 ? done() : fail(new Error(log))));
    });

  async function start(name, token, onExit) {
    const cwd = pathOf(name);
    const entry = ["index.js", "bot.js", "main.js"].find((f) => existsSync(join(cwd, f)));
    if (!entry) throw new Error("التشغيل متاح لمشاريع Node.js فقط (index.js).");
    stop(name, true);
    // The child gets none of this bot's environment: no tokens, no AI keys.
    const env = { PATH: process.env.PATH, HOME: join(cwd, ".home"), TELEGRAM_BOT_TOKEN: token };
    if (existsSync(join(cwd, "package.json")))
      await exec("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
        cwd, env: { PATH: env.PATH, HOME: env.HOME }, timeout: 180_000,
      });
    // Node's permission model keeps the project from reading anything outside its folder.
    const flags = ["--no-warnings", "--permission", `--allow-fs-read=${cwd}${sep}`, `--allow-fs-write=${cwd}${sep}`];
    if (process.allowedNodeEnvironmentFlags.has("--allow-net")) flags.push("--allow-net");
    const child = spawn(process.execPath, [...flags, entry], { cwd, env });
    let log = "";
    const collect = (d) => (log = (log + String(d).replaceAll(token, "***")).slice(-3000));
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.log = () => log;
    running.set(name, child);
    meta[name] = { token };
    saveMeta();
    child.on("exit", (code) => {
      if (running.get(name) !== child) return;
      running.delete(name);
      delete meta[name];
      saveMeta();
      onExit?.(code, log);
    });
    return child;
  }

  return {
    start,
    stop,
    read,
    exists: (name) => validName(name) && existsSync(pathOf(name)),
    list: () => readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name),
    isRunning: (name) => running.has(name),
    log: (name) => running.get(name)?.log() ?? "",
    save(name, files) {
      for (const [rel, body] of Object.entries(files)) {
        const target = join(pathOf(name), rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, body);
      }
    },
    zip: (name) => Buffer.from(zipSync(read(name))),
    remove(name) {
      stop(name);
      rmSync(pathOf(name), { recursive: true, force: true });
    },
    resume: (onExit) =>
      Promise.all(Object.entries(meta).map(([name, m]) => start(name, m.token, (c, l) => onExit(name, c, l)).catch((e) => console.error("resume", name, e.message)))),
    shutdown: () => [...running.keys()].forEach((name) => stop(name, true)),
  };
}
