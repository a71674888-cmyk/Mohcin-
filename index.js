import { existsSync } from "node:fs";
import { connect } from "./llm.js";
import { createBot } from "./bot.js";

if (existsSync(".env")) process.loadEnvFile(".env");
const { OWNER_ID, BOT_AI_KEY, BOT_AI_PROVIDER } = process.env;

// ⬇️⬇️⬇️ حط التوكن هنا ⬇️⬇️⬇️
const token = "9285288802:AAFX14HCVSuSGKZT4FOwmu3Fwgcex6b2Njk";
// ⬆️⬆️⬆️ حط التوكن هنا ⬆️⬆️⬆️

if (!token) throw new Error("TELEGRAM_BOT_TOKEN is missing (see .env.example)");

const dataDir = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || "data";
const { bot, settings, projects, onExit } = await createBot({ token, dataDir, owner: OWNER_ID });

const envKey = BOT_AI_KEY;
if (envKey && !settings.data.keys.some((k) => k.key === envKey))
  await connect(envKey, BOT_AI_PROVIDER).then(settings.addKey, (e) => console.error("AI key from environment failed:", e.kind));

for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    projects.shutdown();
    bot.stop();
  });

await bot.api.setMyCommands(
  Object.entries({
    help: "المساعدة", key: "إضافة رمز ذكاء اصطناعي", keys: "تغيير الرمز", models: "النماذج",
    build: "صنع تطبيق أو بوت", edit: "تطوير مشروع", projects: "مشاريعي", run: "تشغيل مشروع",
    stop: "إيقاف مشروع", zip: "تحميل مشروع", accounts: "تبديل الحساب", new: "حساب جديد", source: "ملف هذا البوت",
  }).map(([command, description]) => ({ command, description })),
);
bot.start({
  onStart: (me) => {
    console.log(`@${me.username} is running`);
    if (settings.data.claim) console.log(`Become the owner: https://t.me/${me.username}?start=${settings.data.claim}`);
    projects.resume(onExit);
  },
});