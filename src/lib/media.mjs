import fsp from "node:fs/promises";
import path from "node:path";
import { getCard, getDetail, getChapterTree, saveVideoNode, isDone } from "./api.mjs";

export const RES_VIDEO = "275002";
export const RES_PPT = "275003";

const stateFile = (cfg) => path.join(cfg.stateDir, "media.jsonl");

async function readJsonl(file) {
  try {
    const text = await fsp.readFile(file, "utf8");
    return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}

export async function scan(page, cfg) {
  const tree = await getChapterTree(page, cfg);
  const media = [];
  const alreadyComplete = [];
  const skipped = [];
  for (const leaf of tree.leaves) {
    const card = await getCard(page, cfg, leaf.chapterId);
    for (const a of card.learning) {
      const { status, data } = await getDetail(page, cfg, { chapterId: leaf.chapterId, activityId: a.activityId });
      if (status !== 1 || !data || !data.resourceId || !data.resourceType) {
        skipped.push({ chapterId: leaf.chapterId, activityId: a.activityId, reason: "detail-incomplete", status });
        continue;
      }
      if (data.resourceType !== RES_VIDEO && data.resourceType !== RES_PPT) {
        skipped.push({ chapterId: leaf.chapterId, activityId: a.activityId, reason: "non-media-type", resourceType: data.resourceType });
        continue;
      }
      const rec = {
        chapterId: leaf.chapterId,
        chapterName: leaf.chapterName,
        activityId: String(a.activityId),
        resourceId: data.resourceId,
        resourceName: data.resourceName,
        resourceType: data.resourceType,
        url: data.url,
        videoTotalTime: data.videoTotalTime,
        videoStudyTime: data.videoStudyTime,
        questionsCount: Array.isArray(data.questions) ? data.questions.length : 0,
        cardDone: isDone(a),
      };
      (rec.cardDone ? alreadyComplete : media).push(rec);
    }
  }
  return { tree, media, alreadyComplete, skipped };
}

// 未观看视频的 videoTotalTime 为空；用真实媒体元数据测量时长（等价于站点的 v.duration）。
// 必须把 video 挂到 DOM 并显式 load()，否则不会加载元数据；内部超时须短于 page.evaluate 的 15s 上限。
export async function measureDuration(page, url) {
  return await page.evaluate(async (u) => {
    const v = document.createElement("video");
    v.preload = "auto";
    v.muted = true;
    v.style.display = "none";
    document.body.appendChild(v);
    const r = await new Promise((resolve) => {
      v.onloadedmetadata = () => resolve({ ok: true, duration: v.duration });
      v.onerror = () => resolve({ ok: false, err: "media-error:" + (v.error && v.error.code) });
      setTimeout(() => resolve({ ok: false, err: "timeout" }), 9000);
      v.src = u;
      v.load();
    });
    v.pause();
    v.removeAttribute("src");
    v.load();
    v.remove();
    return r;
  }, url).catch((e) => ({ ok: false, err: "evaluate:" + String(e).slice(0, 120) }));
}

export function completeValue(rec, measured) {
  if (rec.resourceType === RES_VIDEO) {
    const api = Number(rec.videoTotalTime);
    if (Number.isFinite(api) && api > 0) return api;
    if (measured && measured.ok && Number.isFinite(measured.duration) && measured.duration > 0) return Math.ceil(measured.duration);
    return null;
  }
  // PPT：前端页数组 = questions.map(wordUrl) + 1 个推荐页，末页下标 = questions.length，
  // 故上报值取 max(接口时长, 互动题数量)，两处都无效时拒绝写入。
  const total = Number(rec.videoTotalTime);
  const v = Math.max(Number.isFinite(total) ? total : 0, rec.questionsCount);
  return v > 0 ? Math.floor(v) : null;
}

async function verifyOne(page, cfg, rec, cv) {
  const { status, data } = await getDetail(page, cfg, rec);
  const card = (await getCard(page, cfg, rec.chapterId)).learning.find((a) => String(a.activityId) === rec.activityId);
  const detailOk = status === 1 && Number(data?.videoStudyTime) >= cv && data?.studyStatus === "271003";
  return { detailOk, cardOk: isDone(card), detail: { videoStudyTime: data?.videoStudyTime, studyStatus: data?.studyStatus }, card: card ? { completedFlag: card.completedFlag, studyProgress: card.studyProgress } : null };
}

export async function complete(page, cfg, { limit = Infinity, dryRun = false }) {
  const scanned = await scan(page, cfg);
  const doneIds = new Set((await readJsonl(stateFile(cfg))).filter((r) => r.state === "succeeded").map((r) => r.activityId));
  const queue = scanned.media.filter((m) => !doneIds.has(m.activityId)).slice(0, limit);
  const out = { planned: queue.length, dryRun, records: [], summary: {} };
  for (const rec of queue) {
    const record = { activityId: rec.activityId, chapterId: rec.chapterId, resourceType: rec.resourceType, resourceName: rec.resourceName };
    let measured = null;
    let cv = completeValue(rec, null);
    if (rec.resourceType === RES_VIDEO && cv === null) {
      measured = await measureDuration(page, rec.url);
      cv = completeValue(rec, measured);
      record.measured = measured;
    }
    record.completeValue = cv;
    if (cv === null) { record.state = "needsManual"; record.reason = "no-valid-duration"; }
    else if (dryRun) { record.state = "planned"; }
    else {
      const post = await saveVideoNode(page, cfg, {
        courseId: cfg.courseId, chapterId: rec.chapterId, activityId: rec.activityId, resourceId: rec.resourceId,
        resourceName: rec.resourceName, resourceType: rec.resourceType, videoStudyTime: cv, videoTotalTime: cv,
      });
      record.post = post;
      if (post.http !== 200 || post.status !== 1) record.state = "failed";
      else {
        const v = await verifyOne(page, cfg, rec, cv);
        record.verify = v;
        record.state = v.detailOk && v.cardOk ? "succeeded" : "needsManual";
      }
    }
    out.summary[record.state] = (out.summary[record.state] ?? 0) + 1;
    out.records.push(record);
    if (!dryRun) await fsp.appendFile(stateFile(cfg), JSON.stringify(record) + "\n");
  }
  return out;
}

export async function verify(page, cfg) {
  const tree = await getChapterTree(page, cfg);
  let learning = { total: 0, done: 0 };
  let practice = { total: 0, done: 0 };
  const incomplete = [];
  for (const leaf of tree.leaves) {
    const card = await getCard(page, cfg, leaf.chapterId);
    for (const a of card.learning) { learning.total++; if (isDone(a)) learning.done++; else incomplete.push({ kind: "learning", chapterName: leaf.chapterName, activityId: a.activityId }); }
    for (const a of card.practice) { practice.total++; if (isDone(a)) practice.done++; else incomplete.push({ kind: "practice", chapterName: leaf.chapterName, activityId: a.activityId }); }
  }
  return { targetNumber: tree.targetNumber, studiedNumber: tree.studiedNumber, learning, practice, incomplete };
}
