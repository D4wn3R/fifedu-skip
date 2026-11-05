// 站点接口封装。所有请求都在同源页面内执行（page.fetch），凭证只在页面内读取，不落盘、不打印。
const CRED_KEYS = { enc: "adaptEncryptionData", auth: "adaptAuthorization" };

export async function creds(page) {
  return await page.evaluate((keys) => ({ enc: sessionStorage.getItem(keys.enc), auth: sessionStorage.getItem(keys.auth) }), CRED_KEYS);
}

async function readJson(res, label) {
  if (res.status === 401 || res.status === 403) throw new Error(`${label}: HTTP ${res.status}（登录态失效，停止写入）`);
  let json = null;
  try { json = JSON.parse(res.body); } catch { throw new Error(`${label}: 响应不是 JSON (HTTP ${res.status})`); }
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

export async function saveVideoNode(page, cfg, payload) {
  const c = await creds(page);
  if (!c.enc || !c.auth) throw new Error("缺少 sessionStorage 凭证，停止上报");
  const res = await page.fetch("/adapt-web/activityApi/saveVideoNode", {
    method: "POST",
    headers: { "content-type": "application/json;charset=UTF-8" },
    body: JSON.stringify(payload),
    timeout: 20000,
  });
  if (res.status === 401 || res.status === 403) throw new Error(`saveVideoNode: HTTP ${res.status}（停止所有写入）`);
  let json = null;
  try { json = JSON.parse(res.body); } catch { json = null; }
  return { http: res.status, status: json?.status, message: json?.message };
}

export function isDone(cardItem) {
  if (!cardItem) return false;
  return cardItem.completedFlag === 1 || Number(cardItem.studyProgress) === 100;
}
