import { loadConfig, parseArgs } from "./lib/config.mjs";
import * as api from "./lib/api.mjs";
import * as media from "./lib/media.mjs";
import * as practice from "./lib/practice.mjs";
import { readQuestion } from "./lib/ui.mjs";

const print = (v) => console.log(JSON.stringify(v, null, 1));

async function pickPage(task, cfg) {
  const tabs = await task.tabs();
  const siteTabs = tabs.filter((t) => typeof t.url === "string" && t.url.startsWith(cfg.baseUrl));
  for (const tab of siteTabs) {
    const page = task.page(tab.label);
    const hasCreds = await page
      .evaluate(() => !!(sessionStorage.getItem("adaptEncryptionData") && sessionStorage.getItem("adaptAuthorization")))
      .catch(() => false);
    if (hasCreds) return page;
  }
  const onSite = siteTabs.find((t) => t.active) ?? siteTabs[0];
  if (onSite?.label) return task.page(onSite.label);
  const httpTab = tabs.find((t) => t.openedBy === "agent" && typeof t.url === "string" && /^https?:/.test(t.url));
  if (httpTab?.label) return task.page(httpTab.label);
  return await task.newPage();
}

async function ensureOnSite(page, cfg) {
  const url = await page.url();
  if (!url.startsWith(cfg.baseUrl)) {
    await page.goto(`${cfg.baseUrl}/#/pattern/chapter?courseId=${cfg.courseId}`, { timeout: 60000 });
    await page.waitForLoadState();
    await page.waitForTimeout(2000);
  }
}

async function selftest(page, cfg) {
  const creds = await api.creds(page);
  const tree = await api.getChapterTree(page, cfg);
  const leaf = tree.leaves[0];
  const card = await api.getCard(page, cfg, leaf.chapterId);
  const sample = card.learning[0] ?? card.practice[0];
  const detail = sample ? await api.getDetail(page, cfg, { chapterId: leaf.chapterId, activityId: sample.activityId }) : null;
  return {
    credsPresent: { enc: !!creds.enc, auth: !!creds.auth },
    targetNumber: tree.targetNumber,
    studiedNumber: tree.studiedNumber,
    leaves: tree.leaves.length,
    sampleCard: { chapter: leaf.chapterName, learning: card.learning.length, practice: card.practice.length },
    sampleDetail: detail ? { status: detail.status, resourceType: detail.data?.resourceType } : null,
  };
}

async function scanCmd(page, cfg) {
  const s = await media.scan(page, cfg);
  return {
    targetNumber: s.tree.targetNumber,
    studiedNumber: s.tree.studiedNumber,
    leaves: s.tree.leaves.length,
    learningTotal: s.media.length + s.alreadyComplete.length,
    video: [...s.media, ...s.alreadyComplete].filter((m) => m.resourceType === media.RES_VIDEO).length,
    ppt: [...s.media, ...s.alreadyComplete].filter((m) => m.resourceType === media.RES_PPT).length,
    pending: s.media.length,
    alreadyComplete: s.alreadyComplete.length,
    skipped: s.skipped,
    practicePending: (await practice.pending(page, cfg)).length,
  };
}

async function practiceCmd(page, cfg, { sub, flags }) {
  if (!sub || sub === "list") {
    const list = await practice.pending(page, cfg);
    return { pending: list.length, items: list.slice(0, Number(flags.limit ?? 20)) };
  }
  if (sub === "run") {
    const limit = flags.limit === undefined ? Infinity : Number(flags.limit);
    const concurrency = flags.concurrency === undefined ? 3 : Number(flags.concurrency);
    return await practice.runBatch(page, cfg, { limit, concurrency });
  }
  if (sub === "open") return await practice.openNext(page, cfg, flags.activity);
  if (sub === "answer") {
    const raw = flags.indices ?? flags.choice;
    if (!raw) throw new Error("需要 --indices 0,2 或 --choice A,C");
    const indices = /^[0-9,]+$/.test(String(raw))
      ? String(raw).split(",").map(Number)
      : String(raw).toUpperCase().split("").filter((c) => /[A-Z]/.test(c)).map((c) => c.charCodeAt(0) - 65);
    const out = await practice.answerStep(page, cfg, { indices, fills: flags.fill ? JSON.parse(flags.fill) : [] });
    return out;
  }
  if (sub === "hint") return await practice.hint(page);
  if (sub === "verify") {
    const cur = await practice.getCurrent(cfg);
    if (!cur) return { error: "没有进行中的练习" };
    return await practice.verifyOne(page, cfg, cur.chapterId, cur.activityId);
  }
  throw new Error(`未知 practice 子命令：${sub}（list|run|open|answer|hint|verify）`);
}

export async function main({ argv = [] } = {}) {
  const { sub, argv: rest, flags } = parseArgs(argv);
  const cfg = await loadConfig(flags.space ? { taskSpaceName: flags.space } : {});
  if (!sub || sub === "help") {
    print({ commands: ["selftest", "scan", "media [--limit N] [--dry-run]", "verify", "practice list|run|open|answer|hint|verify", "close"] });
    return;
  }
  try {
    const task = await taskSpace(cfg.taskSpaceName);
    const page = await pickPage(task, cfg);
    await ensureOnSite(page, cfg);
    if (sub === "selftest") return print(await selftest(page, cfg));
    if (sub === "scan") return print(await scanCmd(page, cfg));
    if (sub === "media") {
      const out = await media.complete(page, cfg, { limit: Number(flags.limit ?? Infinity), dryRun: !!flags["dry-run"] });
      return print(out);
    }
    if (sub === "verify") return print(await media.verify(page, cfg));
    if (sub === "practice") return print(await practiceCmd(page, cfg, { sub: rest[1], flags }));
    if (sub === "close") { await task.finish({ keep: [] }); return print({ closed: true }); }
    throw new Error(`未知命令：${sub}`);
  } catch (err) {
    print({ error: err?.message ?? String(err) });
    process.exitCode = 1;
  }
}
