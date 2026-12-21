import test from "node:test";
import assert from "node:assert/strict";
import { AuthError, getChapterTree, mapPool } from "../src/lib/api.mjs";
import { normalizeAnswers, solveActivity } from "../src/lib/practice.mjs";

const json = (obj, status = 200) => ({ status, body: JSON.stringify(obj) });

test("normalizeAnswers 数字串转数字，字母原样保留，非法输入返回空数组", () => {
  assert.deepEqual(normalizeAnswers(["0", "2"]), [0, 2]);
  assert.deepEqual(normalizeAnswers([1, "A"]), [1, "A"]);
  assert.deepEqual(normalizeAnswers([]), []);
  assert.deepEqual(normalizeAnswers(undefined), []);
});

test("mapPool 限制并发、保持顺序", async () => {
  let active = 0;
  let peak = 0;
  const out = await mapPool([1, 2, 3, 4, 5], 2, async (x) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return x * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10]);
  assert.ok(peak <= 2);
});

test("mapPool 首个错误抛出的同时停止派发新任务", async () => {
  const started = [];
  await assert.rejects(
    mapPool([1, 2, 3, 4, 5], 2, async (x) => {
      started.push(x);
      if (x === 1) throw new Error("boom");
      await new Promise((r) => setTimeout(r, 5));
    }),
    /boom/,
  );
  assert.ok(started.length <= 2);
});

function mockPage({ wrong = false, missingAnswer = false, authStatus = null } = {}) {
  const checkBodies = [];
  const item = { chapterId: "ch1", chapterName: "章节", activityId: "a1", activityName: "练习" };
  const page = {
    async fetch(url, opts = {}) {
      if (authStatus) return json({}, authStatus);
      if (url.includes("/activityApi/getBatchNo")) return json({ status: 1, data: "B1" });
      if (url.includes("/questionApi/next")) {
        const questionId = new URL(url, "https://x").searchParams.get("questionId");
        if (questionId === "") {
          return json({
            status: 1,
            data: { questionId: "q1", typeName: "多选题", answerArray: missingAnswer ? [] : ["0", "2"] },
          });
        }
        return json({ status: 1, data: { questionId: "q2", typeName: "单选题", answerArray: ["A"] } });
      }
      if (url.includes("/questionApi/check")) {
        const body = JSON.parse(opts.body);
        checkBodies.push(body);
        const current = body.userAnswerJson.questionId;
        return json({
          status: 1,
          data: { dbList: [{ result: wrong ? 0 : 1 }], nextQuestionId: current === "q1" ? "q2" : "-1" },
        });
      }
      if (url.includes("/courseApi/activityCardDetail")) {
        return json({
          status: 1,
          data: { practiceArray: [{ activityId: "a1", completedFlag: 1, studyProgress: 100 }] },
        });
      }
      throw new Error(`unexpected url: ${url}`);
    },
  };
  return { page, item, checkBodies };
}

test("solveActivity 走接口逐题提交并回查卡片", async () => {
  const { page, item, checkBodies } = mockPage();
  const rec = await solveActivity(page, { courseId: "c1" }, item);
  assert.equal(rec.questions, 2);
  assert.equal(rec.correct, 2);
  assert.equal(rec.wrong, 0);
  assert.equal(rec.ok, true);
  assert.equal(checkBodies.length, 2);
  assert.deepEqual(checkBodies[0].userAnswerJson, { questionId: "q1", userAnswer: [0, 2] });
  assert.deepEqual(checkBodies[1].userAnswerJson, { questionId: "q2", userAnswer: ["A"] });
  assert.equal(checkBodies[0].batchNo, "B1");
});

test("solveActivity 答错计数但不中断", async () => {
  const { page, item } = mockPage({ wrong: true });
  const rec = await solveActivity(page, { courseId: "c1" }, item);
  assert.equal(rec.questions, 2);
  assert.equal(rec.correct, 0);
  assert.equal(rec.wrong, 2);
});

test("solveActivity 缺 answerArray 时不提交并标 needsManual", async () => {
  const { page, item, checkBodies } = mockPage({ missingAnswer: true });
  const rec = await solveActivity(page, { courseId: "c1" }, item);
  assert.equal(checkBodies.length, 0);
  assert.equal(rec.needsManual, true);
  assert.equal(rec.ok, false);
  assert.match(rec.error, /answerArray/);
});

test("solveActivity 遇 403 抛出 AuthError 以中止批量写入", async () => {
  const { page, item } = mockPage({ authStatus: 403 });
  await assert.rejects(solveActivity(page, { courseId: "c1" }, item), AuthError);
});

test("接口返回登录页 HTML 时抛 AuthError 而不是 JSON 解析错误", async () => {
  const page = {
    async fetch() {
      return { status: 200, body: '<html><body>提示 未登录或登录超时，请重新登录！</body></html>' };
    },
  };
  await assert.rejects(getChapterTree(page, { courseId: "c1" }), AuthError);
});
