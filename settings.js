// Owner and AI keys. The file holds secrets, so only this user can read it.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AiError, chat } from "./llm.js";

export function createSettings(dir, ownerFromEnv) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "settings.json");
  const data = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { keys: [], active: 0 };
  const save = () => {
    writeFileSync(file + ".tmp", JSON.stringify(data), { mode: 0o600 });
    renameSync(file + ".tmp", file);
  };
  if (ownerFromEnv) data.owner = String(ownerFromEnv);
  if (!data.owner) data.claim ??= randomBytes(12).toString("hex");
  save();

  return {
    data,
    save,
    claim(userId, code) {
      if (data.owner || code !== data.claim) return false;
      data.owner = String(userId);
      delete data.claim;
      save();
      return true;
    },
    addKey(key) {
      data.keys = data.keys.filter((k) => k.key !== key.key);
      data.keys.push(key);
      data.active = data.keys.length - 1;
      save();
    },
    useKey(i) {
      if (!data.keys[i]) return false;
      delete data.keys[i].dead;
      data.active = i;
      save();
      return true;
    },
    removeKey(i) {
      if (!data.keys[i]) return false;
      data.keys.splice(i, 1);
      data.active = 0;
      save();
      return true;
    },
    // Uses the active key, moving to the next one when its credit ends.
    async ask(system, messages, notify) {
      const order = data.keys.map((_, i) => (data.active + i) % data.keys.length);
      let busy;
      for (const i of order) {
        const key = data.keys[i];
        if (key.dead) continue;
        try {
          const text = await chat(key, system, messages);
          if (data.active !== i) {
            data.active = i;
            save();
            await notify?.(`🔁 انتقلت إلى الرمز رقم ${i + 1} (${key.provider}).`);
          }
          return text;
        } catch (e) {
          if (e.kind === "busy") busy = e;
          else if (e.kind === "credit" || e.kind === "invalid") {
            key.dead = e.kind;
            save();
            await notify?.(`⚠️ الرمز رقم ${i + 1} (${key.provider}) ${e.kind === "credit" ? "انتهى رصيده" : "لم يعد صالحاً"}.`);
          } else throw e;
        }
      }
      throw busy ?? new AiError("nokey", 0, "no working key");
    },
  };
}
