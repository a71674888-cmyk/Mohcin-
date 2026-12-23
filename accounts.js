import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_ACCOUNTS = 10;
const MAX_HISTORY = 20;

export function createStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "accounts.json");
  const db = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const save = () => {
    writeFileSync(file + ".tmp", JSON.stringify(db));
    renameSync(file + ".tmp", file);
  };
  const user = (id) =>
    (db[id] ??= { active: 1, next: 2, accounts: [{ id: 1, name: "الرئيسي", history: [] }] });
  const active = (id) => user(id).accounts.find((a) => a.id === user(id).active);

  return {
    user,
    active,
    add(id, name) {
      const u = user(id);
      name = name.trim().slice(0, 30);
      if (!name) return "empty";
      if (u.accounts.some((a) => a.name === name)) return "exists";
      if (u.accounts.length >= MAX_ACCOUNTS) return "full";
      u.accounts.push({ id: u.next, name, history: [] });
      u.active = u.next++;
      save();
      return "ok";
    },
    switchTo(id, accountId) {
      const u = user(id);
      if (!u.accounts.some((a) => a.id === accountId)) return false;
      u.active = accountId;
      save();
      return true;
    },
    removeActive(id) {
      const u = user(id);
      if (u.accounts.length === 1) return null;
      const gone = active(id);
      u.accounts = u.accounts.filter((a) => a !== gone);
      u.active = u.accounts[0].id;
      save();
      return gone;
    },
    reset(id) {
      active(id).history = [];
      save();
    },
    // Takes the account itself, so a reply lands where the question was asked
    // even if the user switched accounts while waiting.
    remember(account, question, answer) {
      account.history.push({ role: "user", content: question }, { role: "assistant", content: answer });
      account.history = account.history.slice(-MAX_HISTORY);
      save();
    },
  };
}
