# adapt-course

知识图谱 批处理工具：扫描课程树、用站点真实接口完成视频/PPT；使用llm驱动ego按页面控件逐题完成练习
。
## 目录

```
adapt.config.json     课程与工作区配置
bin/adapt-course      CLI（ego-browser 驱动）
src/main.mjs          命令分发
src/lib/api.mjs       站点接口封装（凭证只在页面内使用）
src/lib/media.mjs     媒体扫描 / 完成 / 校验
src/lib/ui.mjs        练习页 DOM 原语与选择器
src/lib/practice.mjs  练习队列与单步状态机
skill/SKILL.md        可复用的操作契约与踩坑清单
state/                运行状态（media.jsonl / practice.jsonl，git 忽略）
```

## 前置

- 已安装 [`ego-browser`](https://lite.ego.app/)，浏览器已登录 [`讯飞智慧教学平台`](https://www.fifedu.com/iplat/html/home/home.html)。
- `adapt.config.json` 填对 `courseId`（页面 URL 的 `courseId` 参数）。

## 用法

```bash
./bin/adapt-course selftest                # 凭证 / 课程树 / 卡片 / 详情
./bin/adapt-course scan                    # 媒体与练习待办统计
./bin/adapt-course media --dry-run         # 只看计划，不写
./bin/adapt-course media --limit 5         # 小批量试跑
./bin/adapt-course media                   # 全部媒体（幂等，可中断重跑）
./bin/adapt-course verify                  # 全量二次校验 + 目标计数

./bin/adapt-course practice list           # 待做练习
./bin/adapt-course practice open           # 打开下一个并输出首题
./bin/adapt-course practice answer --choice A,C
./bin/adapt-course practice hint           # 打开“点击查看提示”（会显示 [答案]，慎用）
./bin/adapt-course practice verify         # 回查当前练习卡片

./bin/adapt-course close                   # 关闭 TaskSpace
```

[`ego-browser`](https://lite.ego.app/) 不传递命令行参数，`bin/adapt-course` 会把参数写入临时文件再由引导脚本读入；直接调用 `src/main.mjs` 时用 `main({ argv: [...] })`。

## 约定

- 媒体：`completeValue` 只来自接口时长或真实媒体元数据，缺失则 `needsManual`，绝不猜。
- 练习：单选/多选已验证；判断题/填空题/复合题会返回 `unsupported-type` 并停止。
- 凭证只在页面内使用，不打印、不落盘。
- 平台答案与教材冲突时按平台 key 完成，并在结果中标注。

## 测试

```bash
npm test        # 纯函数单测：completeValue 的视频/PPT 取值与拒绝分支
```

## 安装为 skill

```bash
ln -s "$PWD/skill" ~/.agents/skills/adapt-course
```
