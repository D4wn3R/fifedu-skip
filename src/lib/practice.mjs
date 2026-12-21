import fsp from "node:fs/promises";
import path from "node:path";
import {
  AuthError,
  checkQuestion,
  getBatchNo,
  getCard,
  getChapterTree,
  isDone,
  mapPool,
  nextQuestion,
} from "./api.mjs";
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
  const cards = await mapPool(tree.leaves, 6, async (leaf) => ({ leaf, card: await getCard(page, cfg, leaf.chapterId) }));
  for (const { leaf, card } of cards) {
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

// 题面接口 answerArray 里的数字串（选项下标）转数字，字母答案原样保留。
export function normalizeAnswers(answerArray) {
  if (!Array.isArray(answerArray)) return [];
  return answerArray.map((x) => (/^\d+$/.test(String(x)) ? Number(x) : x));
}

const MAX_QUESTIONS = 200;

// 接口批刷单个活动：getBatchNo → next(取 answerArray) → check 循环 → 回查卡片。
export async function solveActivity(page, cfg, item) {
  const rec = {
    activityId: item.activityId,
    chapterId: item.chapterId,
    chapterName: item.chapterName,
    activityName: item.activityName,
    questions: 0,
    correct: 0,
    wrong: 0,
    ok: false,
  };
  const batch = await getBatchNo(page, cfg, item);
  if (batch?.status !== 1 || !batch?.data) {
    rec.error = `getBatchNo 失败: status=${batch?.status}`;
    rec.needsManual = true;
    return rec;
  }
  const batchNo = String(batch.data);
  let questionId = "";
  for (let i = 0; i < MAX_QUESTIONS; i++) {
    const next = await nextQuestion(page, cfg, { activityId: item.activityId, batchNo, questionId });
    const q = next?.data;
    if (!q?.questionId) break;
    const userAnswer = normalizeAnswers(q.answerArray);
    if (!userAnswer.length) {
      rec.error = `answerArray 缺失: ${q.typeName ?? "unknown"}`;
      rec.needsManual = true;
      break;
    }
    const chk = await checkQuestion(page, cfg, {
      activityId: item.activityId,
      batchNo,
      questionId: q.questionId,
      userAnswer,
    });
    rec.questions++;
    if (Number(chk?.data?.dbList?.[0]?.result) === 1) rec.correct++;
    else rec.wrong++;
    const nextId = String(chk?.data?.nextQuestionId ?? "");
    if (!nextId || nextId === "-1") break;
    questionId = nextId;
  }
  if (!rec.error) {
    const card = await verifyOne(page, cfg, item.chapterId, item.activityId);
    rec.card = card;
    rec.ok = card.found && (card.completedFlag === 1 || Number(card.studyProgress) === 100);
    if (!rec.ok) rec.needsManual = true;
  }
  return rec;
}

// 批量完成所有未完成练习。每条结果追加到 practice.jsonl（幂等审计）；401/403 立即中止写入。
export async function runBatch(page, cfg, { limit = Infinity, concurrency = 3 } = {}) {
  const list = await pending(page, cfg);
  const queue = Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list;
  if (!queue.length) return { planned: 0, completed: 0, needsManual: 0, failed: 0, remaining: 0, records: [] };
  const records = await mapPool(queue, concurrency, async (item) => {
    let rec;
    try {
      rec = await solveActivity(page, cfg, item);
    } catch (err) {
      if (err instanceof AuthError) throw err;
      rec = {
        activityId: item.activityId,
        chapterId: item.chapterId,
        chapterName: item.chapterName,
        activityName: item.activityName,
        questions: 0,
        correct: 0,
        wrong: 0,
        ok: false,
        needsManual: true,
        error: err?.message ?? String(err),
      };
    }
    await fsp.appendFile(resultsFile(cfg), JSON.stringify(rec) + "\n");
    return rec;
  });
  const completed = records.filter((r) => r.ok).length;
  const needsManual = records.filter((r) => !r.ok && r.needsManual).length;
  const failed = records.filter((r) => !r.ok && !r.needsManual).length;
  return {
    planned: queue.length,
    completed,
    needsManual,
    failed,
    remaining: (await pending(page, cfg)).length,
    records,
  };
}

// 提示会直接给出 [答案]：仅在模型再判断仍不确定时调用，调用方需记录 usedHint。
export async function hint(page) { return await openHint(page); }
