---
name: adapt-course
description: adapt.fifedu.com 课程批处理：扫描课程树、用站点 saveVideoNode 完成视频/PPT、用 getBatchNo/next/check 接口批量完成练习（UI 逐题兜底）。适用于“刷课/完成课程”“马原等课程进度推进”“练习逐题作答”类请求。
---

# adapt-course

站点：`adapt.fifedu.com`（自适应学习系统）。把“课程进度”类请求变成可校验的流程：媒体走站点真实上报接口，练习只走页面控件。

配套工具：本 skill 同仓库的 `bin/adapt-course`（ego-browser 驱动），状态写入 `state/`。

## 何时用

- 需要把某门课程的**视频/PPT 学习活动**标记完成。
- 需要**批量完成练习**（`practice run` 走站点接口并发作答，100% 按站点 answerArray 提交）。
- 需要**逐题交互完成练习**（UI 兜底模式，题目由模型读题判断）。
- 需要核对课程完成度（`targetNumber` / `studiedNumber`）。

不适用：绕过登录、批量导出题库/答案、修改他人进度。

## 前置

1. `ego-browser` 可用，浏览器已登录目标站点（否则接口返回 401/登录页，流程会中止）。
2. 项目内 `adapt.config.json` 的 `courseId` 正确；`taskSpaceName` 默认 `adapt-course`。
3. 一个任务只用一个 TaskSpace，跨轮用同一命名恢复；确认整条链路完成后再 `close`。

```bash
cd <project>
./bin/adapt-course selftest          # 凭证 + 课程树 + 卡片 + 详情
./bin/adapt-course scan              # 媒体分类与待办统计
./bin/adapt-course media             # 批量完成媒体（幂等，可 --limit/--dry-run）
./bin/adapt-course verify            # 全量二次校验 + 目标计数
./bin/adapt-course practice list     # 待做练习
./bin/adapt-course practice run      # 批量完成全部待做练习（--limit N --concurrency 3）
./bin/adapt-course practice open     # 打开下一个未完成练习并输出首题（UI 兜底）
./bin/adapt-course practice answer --indices 0,2   # 或 --choice A,C
./bin/adapt-course practice hint                    # 仅在一次再判断仍不确定时；会显示 [答案]
```

## 数据模型

| 接口 | 用途 | 关键字段 |
|---|---|---|
| `GET /adapt-web/courseApi/newCourseChapterList?courseId=` | 课程树 | `targetNumber`、`studiedNumber`、`courseChapterDtoList[*].children`；叶子 = `activityCount>0` 且无 children |
| `GET /adapt-web/courseApi/activityCardDetail?courseId=&chapterId=` | 章节活动卡 | `learningArray`、`practiceArray`；完成判定 `completedFlag===1` 或 `studyProgress===100` |
| `GET /adapt-web/activityApi/getExercisesList?...&activityType=272001&type=0&taskId=` | 学习活动详情 | `resourceType`（`275002`=视频、`275003`=PPT）、`resourceId`、`videoTotalTime`、`videoStudyTime`、`studyStatus`（`271003`=已完成） |
| `POST /adapt-web/activityApi/saveVideoNode` | 媒体完成上报 | `courseId/chapterId/activityId/resourceId/resourceName/resourceType/videoStudyTime/videoTotalTime` |
| `GET /adapt-web/activityApi/getBatchNo?courseId=&activityId=&chapterId=&vertexId=` | 开始练习批次 | `data`=batchNo |
| `GET /adapt-web/questionApi/next?...&batchNo=&questionId=&ifForce=0&type=2` | 取下一题 | `data.questionId/typeName/answerArray`（answerArray 即正确答案） |
| `POST /adapt-web/questionApi/check` | 提交答案 | body `{activityId,courseId,batchNo,userAnswerJson:{questionId,userAnswer}}`；`data.dbList[0].result===1` 正确，`data.nextQuestionId` 推进（`-1`/空结束） |

只看 `learningArray` 做媒体；媒体类型只认上述两个 `resourceType`，不要按文件名猜。

## 媒体流程（确定性，可全自动）

1. 遍历叶子 → 卡片 → 详情，收集 `resourceType ∈ {275002,275003}` 且卡片未完成的活动。
2. 计算上报值 `completeValue`：
   - 视频：优先用详情 `videoTotalTime`（有限正数）；
   - 若为空（未观看视频常见）：用真实媒体元数据测时长——`video` 元素必须 append 到 DOM 且显式 `load()`，内部超时 9s（`page.evaluate` 自身 15s 上限），取 `ceil(duration)`；
   - PPT：`max(Number(videoTotalTime), questions.length)` 取整。依据：前端页数组 = `questions.map(wordUrl)` + 1 个推荐页，末页下标 = `questions.length`。
3. `videoStudyTime = videoTotalTime = completeValue` 上报一次，要求 HTTP 200 且业务 `status===1`。
4. 双校验：详情 `videoStudyTime>=completeValue && studyStatus==='271003'`；卡片 `completedFlag===1 || studyProgress===100`。任一不满足 → `needsManual`，不重试写请求。
5. 逐活动顺序处理，成功记录进 `state/media.jsonl`，重跑自动跳过（幂等）。

已校准案例：已完成视频接口值 257，实测 257.28 → `ceil` 后一致。

## 练习批刷流程（接口，快）

```text
practice list（并发取卡片）→ 筛选未完成练习
  → 并发（默认 3）单个练习：
      getBatchNo → 循环 [next(questionId) 取 answerArray → check 提交 → nextQuestionId 推进]
      → 结束回查卡片 completedFlag===1 || studyProgress===100 记 ok
  → 结果追加 state/practice.jsonl；401/403 抛 AuthError 中止所有后续写入
```

- `answerArray` 中纯数字串转 `Number`（选项下标），字母（如 `"A"`）原样保留；空/缺失时停止该活动并标 `needsManual`，不提交。
- `nextQuestionId` 为 `-1` 或空即活动结束；单活动最多 200 题上限。
- 回查卡片未通过同样标 `needsManual`；`practice run` 幂等，重跑按服务端卡片状态跳过已完成项。
- 题目答案只用于本次请求，不额外落盘答案内容；`state/practice.jsonl` 仅记录题数/对错统计与校验结果。

## 练习流程（UI 兜底：模型判断 + 页面控件）

```text
open（goto + reload + 点“开始练习”）
  → readQuestion → 模型读题给答案
  → setSelection（只切差异项）→ 点“检查 (Enter)”
  → 反馈分支：
       还不太对 → wrong：重新读题后只允许再判断一次
       出现下一题 → next-question：回到 readQuestion
       出现“显示报告” → 校验卡片 → 通过则记 ok，否则 needsManual
```

- 题型只对 **单选题/多选题** 验证过；`判断题/填空题/复合题` 必须识别 `type` 后停止（`phase:"unsupported-type"`），不要猜。
- 答错后旧选择仍以 `error` 类保留；选中态判定必须是 `/\b(check|error)\b/`，按当前状态只切换差异项，否则会因 toggle 漏选/多选。
- 提示（`点击查看提示`）会直接显示 `[答案]`：只在一次重新判断仍不确定时使用，并在记录里标 `usedHint`。
- **平台答案可能与教材冲突**（实例：`社会形态是（）` 平台 key 为 C，教材定义指向 D）。冲突时按平台 key 完成，但在结果里标注，不把平台 key 当成知识点沉淀。
- 每个练习结束必须回查卡片；`completedFlag===1` 才算 `completed`。

### 选择器表

| 目标 | 选择器 | 备注 |
|---|---|---|
| 题面容器 | `.subject` | 单题渲染 |
| 题型标签 | `.subject .type` | `单选题`/`多选题` |
| 题干 | `.subject .content` | 富文本 |
| 选项项 | `.RCJTmp-group-item` | 第 N 项用 `>> nth=N` |
| 选项文本 | `.RCJTmp-group-item .Word` | 带 `A.` 前缀 |
| 选项状态 | `.RCJTmp-group-item .myRCJTmp` 的 class | 含 `check`（选中）或 `error`（答错保留） |
| 检查按钮 | `text=检查 (Enter)` | 页面唯一 |
| 报告态 | 按钮文本含 `显示报告/查看报告` | 判断活动结束 |
| 正确反馈 | 文本含 `太棒了 回答正确` | — |
| 错误反馈 | 文本含 `还不太对` / `再尝试` | 可重答一次 |
| 开始按钮 | `开始练习/继续练习/继续答题` | 封面页 |

## 已踩坑（务必保留这些约束）

1. **SPA 不重置**：只改 URL hash 切练习时，上一个练习的题面会残留；必须 `goto` 后 `reload()`。
2. **15s 评估上限**：`page.evaluate` 自带超时，内部等待必须更短，否则把“时长不可用”误判并静默降级。
3. **video 元数据**：不挂 DOM 不加载 `loadedmetadata`；不 `load()` 也可能不触发。
4. **选择态语义**：`check|error` 都代表“已选”，单看 `check` 会重复点击导致答案错位。
5. 上传/播放状态不要伪造：不改 `<video>` duration、不写 Vue/storage 进度字段。

## 安全边界

- `sessionStorage` 的 `adaptEncryptionData` / `adaptAuthorization` 只在同源页面请求头里使用；不打印、不落盘、不写日志。
- 批刷模式仅通过站点自身接口 `getBatchNo → next → check` 完成当前练习，不请求答案历史接口、不写入无关字段；UI 模式只由页面按钮产生进度。401/403 或 HTTP 200 的登录页 HTML 一律按登录失效中止写入并报告，不清理 cookie/缓存绕过。

## 结果口径

只用非敏感字段汇报：媒体 `activityId/类型/completeValue/state`；练习 `chapter/activityId/题数/对错/状态`；总目标 `studiedNumber/targetNumber`；`needsManual` 单列说明原因。不输出 `answerArray` 原文。
