import { join } from "node:path";
import { Bot, InlineKeyboard, InputFile } from "grammy";
import { createStore, MAX_ACCOUNTS } from "./accounts.js";
import { connect, listModels, looksLikeKey, PROVIDERS } from "./llm.js";
import { BUILD_PROMPT, createProjects, parseFiles, validName } from "./projects.js";
import { createSettings } from "./settings.js";
import { sourceZip } from "./source.js";

const CHAT_PROMPT = "أنت مساعد مفيد وخبير برمجة داخل بوت تيليجرام. أجب بلغة المستخدم بنص عادي.";

const HELP = `🤖 أهلاً! أنا مساعدك الذكي وصانع البوتات.

🔑 رموز الذكاء الاصطناعي
أرسل الرمز مباشرة، أو: /key الرمز [اسم المزود أو رابطه]
/keys عرض الرموز وتغييرها
/models و /model لتغيير النموذج

🛠 المشاريع
/build اسم وصف — صنع تطبيق أو بوت
/edit اسم التعديل — تطوير مشروع
/projects قائمة المشاريع
/zip اسم — تحميل ملفاته
/run اسم — تشغيله بتوكن بوت
/stop اسم ، /logs اسم ، /remove اسم

👤 الحسابات
/accounts ، /new اسم ، /reset ، /delete

📦 /source ملف هذا البوت لتشغيله في مكان آخر
يمكنك أيضاً إرسال ملف نصي مع سؤالك عنه.`;

const NEED_KEY = `💳 لا يوجد رمز ذكاء اصطناعي يعمل. أرسل رمزاً جديداً مشحوناً هنا وسأحذف رسالتك فوراً.
إن لم أعرف المزود: /key الرمز deepseek
المزودون: ${Object.keys(PROVIDERS).join("، ")}
أو رابط أي خدمة متوافقة مع OpenAI: /key الرمز https://example.com/v1`;

export async function createBot({ token, dataDir, owner, botConfig }) {
  const bot = new Bot(token, botConfig);
  const settings = createSettings(dataDir, owner);
  const store = createStore(dataDir);
  const projects = createProjects(join(dataDir, "projects"));
  let busy = false;
  let waitingToken = null;
  const jobs = new Set();

  const send = async (chatId, text) => {
    for (let i = 0; i < text.length; i += 4000) await bot.api.sendMessage(chatId, text.slice(i, i + 4000));
  };
  const onExit = (name, code, log) =>
    send(settings.data.owner, `⛔ توقف المشروع ${name} (رمز ${code}).\n${log.slice(-1500)}`).catch(() => {});

  const dm = bot.chatType("private");

  dm.use(async (ctx, next) => {
    if (String(ctx.from.id) === settings.data.owner) return next();
    const code = ctx.msg?.text?.match(/^\/(?:start|claim) (\S+)/)?.[1];
    if (code && settings.claim(ctx.from.id, code)) return ctx.reply("✅ أصبحت مالك البوت.\n\n" + HELP);
    return ctx.reply("هذا البوت خاص.");
  });

  // Secrets are removed from the chat as soon as they are read.
  const hide = (ctx) => ctx.deleteMessage().catch(() => ctx.reply("احذف رسالتك التي فيها الرمز يدوياً."));

  async function addKey(ctx, secret, hint) {
    await hide(ctx);
    await ctx.reply("⏳ أفحص الرمز...");
    try {
      const key = await connect(secret, hint);
      settings.addKey(key);
      await ctx.reply(`✅ الرمز يعمل.\nالمزود: ${key.provider}\nالنموذج: ${key.model}`);
    } catch (e) {
      const why = {
        unknown: "لم أعرف المزود. أرسل: /key الرمز اسم_المزود",
        credit: "الرمز لا يحتوي على رصيد.",
        invalid: "الرمز غير صحيح.",
        busy: "المزود مشغول أو تجاوزت الحد، حاول بعد قليل.",
      }[e.kind];
      await ctx.reply(`❌ ${why ?? "تعذر الفحص: " + e.message}`);
    }
  }

  const keyList = () => {
    const kb = new InlineKeyboard();
    settings.data.keys.forEach((k, i) => {
      const mark = k.dead ? "❌" : i === settings.data.active ? "✅" : "▫️";
      kb.text(`${mark} ${i + 1}. ${k.provider} …${k.key.slice(-4)}`, `key:${i}`).text("🗑", `delkey:${i}`).row();
    });
    return kb;
  };

  dm.command(["start", "help"], (ctx) => ctx.reply(HELP));
  dm.command("key", (ctx) => {
    const [secret, hint] = ctx.match.trim().split(/\s+/);
    return secret ? addKey(ctx, secret, hint) : ctx.reply(NEED_KEY);
  });
  dm.command("keys", (ctx) =>
    settings.data.keys.length ? ctx.reply("اختر الرمز المستخدم:", { reply_markup: keyList() }) : ctx.reply(NEED_KEY));
  dm.callbackQuery(/^(key|delkey):(\d+)$/, async (ctx) => {
    const i = Number(ctx.match[2]);
    const ok = ctx.match[1] === "key" ? settings.useKey(i) : settings.removeKey(i);
    await ctx.answerCallbackQuery(ok ? "تم" : "غير موجود");
    if (ok) await ctx.editMessageReplyMarkup({ reply_markup: keyList() }).catch(() => {});
  });

  dm.command("models", async (ctx) => {
    const key = settings.data.keys[settings.data.active];
    if (!key) return ctx.reply(NEED_KEY);
    const models = await listModels(key).catch(() => []);
    await send(ctx.chat.id, `النموذج الحالي: ${key.model}\nللتغيير: /model الاسم\n\n${models.slice(0, 80).join("\n") || "المزود لا يعرض قائمة."}`);
  });
  dm.command("model", (ctx) => {
    const key = settings.data.keys[settings.data.active];
    if (!key || !ctx.match.trim()) return ctx.reply("أضف رمزاً أولاً ثم: /model الاسم");
    key.model = ctx.match.trim();
    settings.save();
    return ctx.reply(`✅ النموذج: ${key.model}`);
  });

  // Long AI work runs in the background so buttons and /stop stay responsive.
  async function job(ctx, work) {
    if (!settings.data.keys.some((k) => !k.dead)) return ctx.reply(NEED_KEY);
    if (busy) return ctx.reply("⏳ انتظر حتى أنتهي من الطلب السابق.");
    busy = true;
    const task = (async () => {
      await ctx.replyWithChatAction("typing");
      await work((system, messages) => settings.ask(system, messages, (t) => ctx.reply(t)));
    })()
      .catch(async (e) => {
        console.error("job failed:", e.status ?? "", e.message);
        const text = e.kind === "nokey" ? NEED_KEY : e.kind === "busy" ? "المزود مشغول، حاول بعد قليل." : `❌ فشل الطلب: ${e.message.slice(0, 500)}`;
        await ctx.reply(text).catch(() => {});
      })
      .finally(() => {
        busy = false;
        jobs.delete(task);
      });
    jobs.add(task);
  }

  async function sendProject(ctx, name) {
    await ctx.replyWithDocument(new InputFile(projects.zip(name), `${name}.zip`));
  }

  async function build(ctx, name, request, editing) {
    await job(ctx, async (ask) => {
      await ctx.reply(editing ? "🛠 أعدّل المشروع..." : "🛠 أصنع المشروع، قد يستغرق دقائق...");
      const current = editing
        ? Object.entries(projects.read(name)).map(([p, b]) => `=== FILE: ${p} ===\n${b}\n=== END ===`).join("\n") +
          "\n\nReturn every changed file in full. Requested change:\n"
        : "";
      const { files, summary } = parseFiles(await ask(BUILD_PROMPT, [{ role: "user", content: current + request }]));
      if (!Object.keys(files).length) return ctx.reply("لم ينتج النموذج ملفات. أعد المحاولة أو غيّر النموذج بـ /models");
      const wasRunning = projects.isRunning(name);
      projects.save(name, files);
      await send(ctx.chat.id, `✅ ${name}: ${Object.keys(files).join("، ")}\n\n${summary}`);
      await sendProject(ctx, name);
      await ctx.reply(wasRunning ? `لتطبيق التعديل: /run ${name}` : `للتشغيل: /run ${name}`);
    });
  }

  const argName = (ctx) => ctx.match.trim().split(/\s+/)[0] ?? "";
  const withProject = (handler) => (ctx) => {
    const name = argName(ctx);
    return projects.exists(name) ? handler(ctx, name) : ctx.reply("اكتب اسم مشروع موجود، انظر /projects");
  };

  dm.command("build", (ctx) => {
    const [, name, request] = ctx.match.match(/^(\S+)\s+([\s\S]+)$/) ?? [];
    if (!name || !validName(name)) return ctx.reply("مثال: /build shop بوت متجر يعرض المنتجات ويستقبل الطلبات\n(الاسم بحروف إنجليزية)");
    if (projects.exists(name)) return ctx.reply(`المشروع موجود، استخدم: /edit ${name} التعديل`);
    return build(ctx, name, request, false);
  });
  dm.command("edit", withProject((ctx, name) => {
    const request = ctx.match.trim().slice(name.length).trim();
    return request ? build(ctx, name, request, true) : ctx.reply(`مثال: /edit ${name} أضف زر المساعدة`);
  }));
  dm.command("projects", (ctx) =>
    ctx.reply(projects.list().map((n) => `${projects.isRunning(n) ? "🟢" : "⚪️"} ${n}`).join("\n") || "لا توجد مشاريع. ابدأ بـ /build"));
  dm.command("zip", withProject(sendProject));
  dm.command("run", withProject((ctx, name) => {
    waitingToken = name;
    return ctx.reply(`أرسل توكن البوت (من @BotFather) لتشغيل ${name}. سأحذف رسالتك.\nراجع الكود أولاً بـ /zip ${name}. للإلغاء: /cancel`);
  }));
  dm.command("cancel", (ctx) => {
    waitingToken = null;
    return ctx.reply("تم الإلغاء.");
  });
  dm.command("stop", withProject((ctx, name) => ctx.reply(projects.stop(name) ? "⏹ تم الإيقاف." : "المشروع متوقف أصلاً.")));
  dm.command("logs", withProject((ctx, name) => ctx.reply(projects.log(name) || "لا يوجد سجل لمشروع متوقف أو صامت.")));
  dm.command("remove", withProject((ctx, name) =>
    ctx.reply(`حذف المشروع ${name} نهائياً؟`, { reply_markup: new InlineKeyboard().text("نعم، احذف", `remove:${name}`) })));
  dm.callbackQuery(/^remove:(.+)$/, async (ctx) => {
    if (projects.exists(ctx.match[1])) projects.remove(ctx.match[1]);
    await ctx.answerCallbackQuery();
    await ctx.editMessageText("🗑 تم الحذف.");
  });
  dm.command("source", (ctx) => ctx.replyWithDocument(new InputFile(sourceZip(), "telegram-bot.zip")));

  const accountKeys = (userId) => {
    const u = store.user(userId);
    const kb = new InlineKeyboard();
    for (const a of u.accounts) kb.text(`${a.id === u.active ? "✅ " : ""}${a.name}`, `switch:${a.id}`).row();
    return kb;
  };
  dm.command("accounts", (ctx) => ctx.reply("اختر الحساب:", { reply_markup: accountKeys(ctx.from.id) }));
  dm.command("new", (ctx) => {
    const result = store.add(ctx.from.id, ctx.match);
    return ctx.reply({
      ok: `تم إنشاء الحساب «${store.active(ctx.from.id).name}» والتبديل إليه.`,
      empty: "مثال: /new العمل",
      exists: "يوجد حساب بهذا الاسم.",
      full: `الحد الأقصى ${MAX_ACCOUNTS} حسابات.`,
    }[result]);
  });
  dm.command("reset", (ctx) => {
    store.reset(ctx.from.id);
    return ctx.reply(`تم مسح محادثة «${store.active(ctx.from.id).name}».`);
  });
  dm.command("delete", (ctx) => {
    const account = store.active(ctx.from.id);
    return ctx.reply(`حذف الحساب «${account.name}» ومحادثته؟`, {
      reply_markup: new InlineKeyboard().text("نعم، احذف", `delete:${account.id}`),
    });
  });
  dm.callbackQuery(/^switch:(\d+)$/, async (ctx) => {
    if (!store.switchTo(ctx.from.id, Number(ctx.match[1]))) return ctx.answerCallbackQuery("الحساب غير موجود");
    await ctx.answerCallbackQuery(`الحساب الحالي: ${store.active(ctx.from.id).name}`);
    await ctx.editMessageReplyMarkup({ reply_markup: accountKeys(ctx.from.id) }).catch(() => {});
  });
  dm.callbackQuery(/^delete:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    if (store.active(ctx.from.id).id !== Number(ctx.match[1])) return ctx.editMessageText("تغيّر الحساب، أرسل /delete من جديد.");
    const gone = store.removeActive(ctx.from.id);
    await ctx.editMessageText(gone ? `تم حذف «${gone.name}».` : "لا يمكن حذف الحساب الوحيد.");
  });

  const converse = (ctx, question) => {
    const account = store.active(ctx.from.id);
    return job(ctx, async (ask) => {
      const text = (await ask(CHAT_PROMPT, [...account.history, { role: "user", content: question }])) || "لا يوجد رد.";
      store.remember(account, question, text);
      await send(ctx.chat.id, text);
    });
  };

  dm.on("message:text", async (ctx) => {
    const text = ctx.msg.text.trim();
    if (/^\d{6,}:[\w-]{30,}$/.test(text)) {
      await hide(ctx);
      const name = waitingToken;
      if (!name) return ctx.reply("وصلني توكن بوت. أرسل /run اسم_المشروع أولاً.");
      if (text === token) return ctx.reply("هذا توكن البوت الرئيسي، أنشئ بوتاً آخر من @BotFather.");
      waitingToken = null;
      await ctx.reply("⏳ أجهز المشروع وأشغله...");
      try {
        await projects.start(name, text, (code, log) => onExit(name, code, log));
        return ctx.reply(`🟢 بدأ تشغيل ${name}. للسجل: /logs ${name}`);
      } catch (e) {
        return ctx.reply(`❌ لم يبدأ: ${e.message.slice(-1000)}`);
      }
    }
    if (looksLikeKey(text)) return addKey(ctx, text);
    if (text.startsWith("/")) return ctx.reply("أمر غير معروف، انظر /help");
    return converse(ctx, text);
  });

  dm.on("message:document", async (ctx) => {
    const doc = ctx.msg.document;
    if (doc.file_size > 100_000) return ctx.reply("أقصى حجم للملف النصي 100 كيلوبايت.");
    const file = await ctx.getFile();
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
    const body = await res.text();
    if (body.includes("\0")) return ctx.reply("أقرأ الملفات النصية فقط.");
    return converse(ctx, `${ctx.msg.caption ?? "اشرح هذا الملف"}\n\nالملف ${doc.file_name}:\n${body}`);
  });

  bot.catch((err) => console.error("update failed:", err.error?.message ?? err.message));
  return { bot, settings, projects, onExit, idle: () => Promise.all(jobs) };
}
