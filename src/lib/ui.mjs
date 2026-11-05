// 练习页 DOM 原语。选择器只对已验证的题型（单选题/多选题）成立；
// 其他题型（判断/填空/复合）必须由调用方识别 type 后停止，不要猜。
export const SUPPORTED_TYPES = ["单选题", "多选题"];

export function practiceUrl(cfg, item) {
  return `${cfg.baseUrl}/#/study/study?courseId=${cfg.courseId}&chapterId=${item.chapterId}&activityType=272002&activityId=${item.activityId}&type=chapter`;
}

export async function readQuestion(page) {
  return await page.evaluate(() => {
    const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const subj = document.querySelector(".subject");
    const fb = [...document.querySelectorAll("div,span")]
      .filter((el) => el.children.length === 0 && /太棒了|还不太对|回答正确|再尝试/.test(el.innerText ?? ""))
      .map((el) => clean(el.innerText));
    return {
      type: clean(subj?.querySelector(".type")?.innerText),
      stem: clean(subj?.querySelector(".content")?.innerText),
      grp: [...document.querySelectorAll(".RCJTmp-group-item")].map((el) => ({
        text: clean(el.querySelector(".Word")?.innerText),
        selected: /\b(check|error)\b/.test(el.querySelector(".myRCJTmp")?.className ?? ""),
      })),
      inputs: [...document.querySelectorAll(".subject input, .subject textarea")].map((el) => ({ tag: el.tagName, type: el.type, val: el.value, ph: el.placeholder })),
      buttons: [...document.querySelectorAll("button")].map((b) => clean(b.innerText)).filter(Boolean),
      feedback: [...new Set(fb)],
    };
  });
}

export const isReport = (q) => q.buttons.some((b) => /显示报告|查看报告|查看成绩/.test(b));
export const isWrong = (q) => q.feedback.some((f) => /还不太对|再尝试/.test(f));

// 选中态：.myRCJTmp 带 check(正常选中) 或 error(答错后仍保留的旧选择)。
// 必须按“当前实际状态”只切换差异项；无脑重复点击会因 toggle 造成漏选/多选。
export async function setSelection(page, want) {
  for (let i = 0; i < want.length; i++) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const on = await page.evaluate(
        (idx) => /\b(check|error)\b/.test(document.querySelectorAll(".RCJTmp-group-item")[idx]?.querySelector(".myRCJTmp")?.className ?? ""),
        i,
      );
      if (on === want[i]) break;
      await page.click(`.RCJTmp-group-item >> nth=${i}`, { label: `调整第${i + 1}项` });
      await page.waitForTimeout(450);
    }
  }
  return await page.evaluate(() =>
    [...document.querySelectorAll(".RCJTmp-group-item")].map((el) => /\b(check|error)\b/.test(el.querySelector(".myRCJTmp")?.className ?? "")),
  );
}

export async function openPractice(page, cfg, item) {
  await page.goto(practiceUrl(cfg, item), { timeout: 60000 });
  // 仅改 hash 不会重建 SPA 状态，会残留上一个练习的题面，必须 reload。
  await page.reload({ timeout: 60000 });
  await page.waitForLoadState();
  await page.waitForTimeout(2200);
  const started = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 25; i++) {
      const b = [...document.querySelectorAll("button")].find((x) => /开始练习|继续练习|继续答题/.test(x.innerText));
      if (b) { b.click(); return b.innerText.trim(); }
      await wait(400);
    }
    return null;
  });
  await page.waitForTimeout(3000);
  return started;
}

export async function answerOnce(page, { indices = [], fills = [] }) {
  const before = await readQuestion(page);
  if (before.grp.length) await setSelection(page, before.grp.map((_, i) => indices.includes(i)));
  for (const f of fills) {
    if (f.index !== undefined) await page.fill(`.subject input >> nth=${f.index}`, f.value);
    else await page.fill(`.subject textarea >> nth=${f.order ?? 0}`, f.value);
  }
  await page.click("text=检查 (Enter)", { label: "检查答案" });
  let q = before;
  for (let i = 0; i < 24; i++) {
    await page.waitForTimeout(500);
    q = await readQuestion(page);
    if (isWrong(q) || isReport(q)) return { before, after: q };
    if (q.stem && q.stem !== before.stem) return { before, after: q };
    if (!q.type && !q.stem && !q.buttons.includes("检查 (Enter)")) return { before, after: q };
  }
  return { before, after: q };
}

// 提示会直接给出 [答案]：只在再分析仍不确定时调用，并记录 usedHint。
export async function openHint(page) {
  const clicked = await page.evaluate(() => {
    const el = [...document.querySelectorAll("*")].find((n) => n.children.length === 0 && /点击查看提示/.test(n.innerText ?? ""));
    let t = el;
    for (let i = 0; i < 4 && t; i++) { if (t.tagName === "DIV" || t.tagName === "SPAN") t.click(); t = t.parentElement; }
    return !!el;
  });
  await page.waitForTimeout(1500);
  const body = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
  const m = body.match(/\[答案\]\s*([A-Z]+)/);
  return { clicked, answer: m ? m[1] : null };
}
