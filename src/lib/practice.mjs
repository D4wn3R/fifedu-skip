import fsp from "node:fs/promises";
import path from "node:path";
import { getCard, getChapterTree, isDone } from "./api.mjs";
import { answerOnce, isReport, isWrong, openHint, openPractice, readQuestion, SUPPORTED_TYPES } from "./ui.mjs";

const resultsFile = (cfg) => path.join(cfg.stateDir, "practice.jsonl");
const currentFile = (cfg) => path.join(cfg.stateDir, "practice-current.json");

async function readJsonl(file) {
  try {
    const text = await fsp.readFile(file, "utf8");
    return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}

export async function results(cfg) { return await readJsonl(resultsFile(cfg)); }

export async function pending(page, cfg) {
  const leaves = [];
  const tree = await getChapterTree(page, cfg);
  for (const leaf of tree.leaves) {
    const card = await getCard(page, cfg, leaf.chapterId);
    for (const a of card.practice) {
      if (!isDone(a)) leaves.push({ chapterId: leaf.chapterId, chapterName: leaf.chapterName, activityId: String(a.activityId), activityName: a.activityName });
    }
  }
  return leaves;
}

export async function verifyOne(page, cfg, chapterId, activityId) {
  const card = (await getCard(page, cfg, chapterId)).practice.find((a) => String(a.activityId) === String(activityId));
  return card ? { found: true, completedFlag: card.completedFlag, studyProgress: card.studyProgress, studyStatus: card.studyStatus } : { found: false };
}

export async function getCurrent(cfg) {
  try { return JSON.parse(await fsp.readFile(currentFile(cfg), "utf8")); } catch { return null; }
}
export async function setCurrent(cfg, v) { await fsp.writeFile(currentFile(cfg), JSON.stringify(v)); }

export async function openNext(page, cfg, activityId) {
  const doneIds = new Set((await results(cfg)).filter((r) => r.ok).map((r) => r.activityId));
  const list = (await pending(page, cfg)).filter((p) => !doneIds.has(p.activityId));
  const item = activityId ? list.find((p) => p.activityId === activityId) : list[0];
  if (!item) return { done: true, remaining: 0 };
  const started = await openPractice(page, cfg, item);
  await setCurrent(cfg, item);
  const q = await readQuestion(page);
  return { done: false, remaining: list.length, started, item, question: publicQuestion(q) };
}

export function publicQuestion(q) {
  const supported = SUPPORTED_TYPES.includes(q.type);
  return {
    type: q.type,
    supported,
    stem: q.stem,
    options: q.grp.map((g, i) => `${i}. ${g.text}`),
    selected: q.grp.map((g, i) => (g.selected ? i : null)).filter((x) => x !== null),
    inputs: q.inputs,
    buttons: q.buttons,
    feedback: q.feedback,
    report: isReport(q),
  };
}

// 一轮作答：提交后判断 错误 / 同活动下一题 / 活动结束。
export async function answerStep(page, cfg, { indices = [], fills = [] }) {
  const cur = await getCurrent(cfg);
  if (!cur) throw new Error("没有进行中的练习，先运行 practice open");
  const q = await readQuestion(page);
  if (q.type && !SUPPORTED_TYPES.includes(q.type)) {
    return { phase: "unsupported-type", type: q.type, hint: "题型未验证，停止该活动并标记 needsManual" };
  }
  const { after } = await answerOnce(page, { indices, fills });
  if (isWrong(after)) return { phase: "wrong", question: publicQuestion(after) };
  if (!isReport(after)) return { phase: "next-question", question: publicQuestion(after) };
  const card = await verifyOne(page, cfg, cur.chapterId, cur.activityId);
  const ok = card.found && (card.completedFlag === 1 || Number(card.studyProgress) === 100);
  await fsp.appendFile(resultsFile(cfg), JSON.stringify({ activityId: cur.activityId, chapterId: cur.chapterId, chapterName: cur.chapterName, ok, card }) + "\n");
  return { phase: "activity-done", activityId: cur.activityId, ok, card, remaining: (await pending(page, cfg)).length };
}

// 提示会直接给出 [答案]：仅在模型再判断仍不确定时调用，调用方需记录 usedHint。
export async function hint(page) { return await openHint(page); }
