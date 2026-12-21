// 站点接口封装。所有请求都在同源页面内执行（page.fetch），凭证只在页面内读取，不落盘、不打印。
const CRED_KEYS = { enc: "adaptEncryptionData", auth: "adaptAuthorization" };

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthError";
  }
}

export async function creds(page) {
  return await page.evaluate((keys) => ({ enc: sessionStorage.getItem(keys.enc), auth: sessionStorage.getItem(keys.auth) }), CRED_KEYS);
}

export async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  const width = Math.max(1, Math.min(Number(concurrency) || 1, items.length));
  let next = 0;
  let failed = null;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (err) {
        failed ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  if (failed) throw failed;
  return out;
}

async function readJson(res, label) {
  if (res.status === 401 || res.status === 403) throw new AuthError(`${label}: HTTP ${res.status}（登录态失效，停止写入）`);
  let json = null;
  try { json = JSON.parse(res.body); } catch {
    if (typeof res.body === "string" && (/^\s*</.test(res.body) || /未登录或登录超时|重新登录/.test(res.body))) {
      throw new AuthError(`${label}: HTTP ${res.status} 返回登录页（登录态失效，停止写入）`);
    }
    throw new Error(`${label}: 响应不是 JSON (HTTP ${res.status})`);
  }
  return { http: res.status, json };
}

export async function getCard(page, cfg, chapterId) {
  const { http, json } = await readJson(
    await page.fetch(`/adapt-web/courseApi/activityCardDetail?courseId=${cfg.courseId}&chapterId=${chapterId}`, { timeout: 20000 }),
    "activityCardDetail",
  );
  if (json.status !== 1 || !json.data) throw new Error(`activityCardDetail: http=${http} status=${json.status}`);
  return { learning: json.data.learningArray ?? [], practice: json.data.practiceArray ?? [] };
}

export async function getDetail(page, cfg, { chapterId, activityId }) {
  const url = `/adapt-web/activityApi/getExercisesList?courseId=${cfg.courseId}&chapterId=${chapterId}&activityId=${activityId}&activityType=272001&type=0&taskId=`;
  const { http, json } = await readJson(await page.fetch(url, { timeout: 20000 }), "getExercisesList");
  return { http, status: json.status, data: json.data ?? null };
}

export async function getChapterTree(page, cfg) {
  const { json } = await readJson(
    await page.fetch(`/adapt-web/courseApi/newCourseChapterList?courseId=${cfg.courseId}`, { timeout: 20000 }),
    "newCourseChapterList",
  );
  if (json.status !== 1 || !json.data) throw new Error("newCourseChapterList: 缺少 data");
  const leaves = [];
  (function walk(node) {
    const kids = node.children ?? [];
    if ((node.activityCount ?? 0) > 0 && kids.length === 0) leaves.push({ chapterId: node.chapterId, chapterName: node.chapterName });
    for (const k of kids) walk(k);
  })({ children: json.data.courseChapterDtoList ?? [] });
  return { targetNumber: Number(json.data.targetNumber), studiedNumber: Number(json.data.studiedNumber), leaves };
}

export async function getBatchNo(page, cfg, { chapterId, activityId }) {
  const { json } = await readJson(
    await page.fetch(
      `/adapt-web/activityApi/getBatchNo?courseId=${cfg.courseId}&activityId=${activityId}&chapterId=${chapterId}&vertexId=`,
      { timeout: 20000 },
    ),
    "getBatchNo",
  );
  return json;
}

export async function nextQuestion(page, cfg, { activityId, batchNo, questionId = "" }) {
  const url =
    `/adapt-web/questionApi/next?activityId=${activityId}&courseId=${cfg.courseId}` +
    `&batchNo=${encodeURIComponent(batchNo)}&questionId=${encodeURIComponent(questionId)}&ifForce=0&type=2`;
  const { json } = await readJson(await page.fetch(url, { timeout: 20000 }), "question/next");
  return json;
}

export async function checkQuestion(page, cfg, { activityId, batchNo, questionId, userAnswer }) {
  const { json } = await readJson(
    await page.fetch("/adapt-web/questionApi/check", {
      method: "POST",
      headers: { "content-type": "application/json;charset=UTF-8" },
      body: JSON.stringify({
        activityId,
        courseId: cfg.courseId,
        batchNo,
        userAnswerJson: { questionId, userAnswer },
      }),
      timeout: 20000,
    }),
    "question/check",
  );
  return json;
}

export async function saveVideoNode(page, cfg, payload) {
  const c = await creds(page);
  if (!c.enc || !c.auth) throw new Error("缺少 sessionStorage 凭证，停止上报");
  const res = await page.fetch("/adapt-web/activityApi/saveVideoNode", {
    method: "POST",
    headers: { "content-type": "application/json;charset=UTF-8" },
    body: JSON.stringify(payload),
    timeout: 20000,
  });
  if (res.status === 401 || res.status === 403) throw new AuthError(`saveVideoNode: HTTP ${res.status}（停止所有写入）`);
  let json = null;
  try { json = JSON.parse(res.body); } catch { json = null; }
  return { http: res.status, status: json?.status, message: json?.message };
}

export function isDone(cardItem) {
  if (!cardItem) return false;
  return cardItem.completedFlag === 1 || Number(cardItem.studyProgress) === 100;
}
