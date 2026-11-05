import test from "node:test";
import assert from "node:assert/strict";
import { completeValue, RES_VIDEO, RES_PPT } from "../src/lib/media.mjs";

const video = (extra = {}) => ({ resourceType: RES_VIDEO, videoTotalTime: null, questionsCount: 0, ...extra });
const ppt = (extra = {}) => ({ resourceType: RES_PPT, videoTotalTime: null, questionsCount: 0, ...extra });

test("视频优先使用接口时长", () => {
  assert.equal(completeValue(video({ videoTotalTime: "257" }), { ok: true, duration: 257.28 }), 257);
});

test("视频缺少接口时长时取测量值上限", () => {
  assert.equal(completeValue(video(), { ok: true, duration: 230.137333 }), 231);
});

test("视频测量失败不猜值", () => {
  assert.equal(completeValue(video(), { ok: false, err: "timeout" }), null);
  assert.equal(completeValue(video(), null), null);
});

test("视频接口时长为 0 视为缺失", () => {
  assert.equal(completeValue(video({ videoTotalTime: "0" }), { ok: true, duration: 12.2 }), 13);
});

test("PPT 取互动题数量与接口时长的较大者（末页下标 = questions.length）", () => {
  assert.equal(completeValue(ppt({ questionsCount: 8 })), 8);
  assert.equal(completeValue(ppt({ questionsCount: 3, videoTotalTime: "12" })), 12);
  assert.equal(completeValue(ppt({ questionsCount: 0, videoTotalTime: "0" })), null);
});
