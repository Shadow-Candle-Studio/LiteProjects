# Prompt — 让 AI 把 Art Pipeline 接上 Cocos（写 meme json）

## 你的角色

你是一个 n8n + Cocos Creator 工程师，负责修改一个已经存在的自动化工作流。
不要从零设计，**复用现有实现**。

## 背景

这是一个 2D 休闲游戏 CoinDuel 的美术生产管线，由三部分组成：

1. **Google Sheet** — 定义要做什么资产（`Asset_Tasks` 表：asset_id / layer_type / theme / description / status / error_reason / output_url）
2. **n8n** — 编排：监听 Drive、查表、调 Python 质检服务、归档、发布到 CDN
3. **Cocos Creator 3.8.8** — 游戏运行时，从 CDN 拉贴图

## 当前状态（已确认的事实，不要假设）

### 已能工作的部分

- `CoinDuel — Art Pipeline (Raw Upload → QA → Approved/Rejected)` 工作流已启用（active），21 个节点
- 它监听 Drive 的 `01_Raw_Upload`，查 Sheet，调用本地 Python 服务做「去背 + 质检 + 加阴影」
- 通过后：上传到 `02_Approved_Assets/<theme>/`，Sheet 标 `Done`
- 然后调用子工作流：节点名 `Publish to CDN`，类型 `executeWorkflow`，`waitForSubWorkflow: true`
- 传三个参数：
  ```js
  asset_id:     {{ $('Resolve Task + Build Params1').first().json.asset_id }}
  theme:        {{ $('Resolve Task + Build Params1').first().json.theme }}
  image_base64: {{ $('Pipeline: Cutout + QA + Finish1').first().json.output_base64 }}
  ```

### 子工作流

`CoinDuel — Google Drive → CDN Manifest`（active，29 节点），已有两条入口：

- **入口 A（art pipeline 调用）**：`executeWorkflowTrigger` 节点，名为 `When Called by Art Pipeline`
- **入口 B（Drive 直投）**：`googleDriveTrigger`，监听名为 `CoinDuel CDN Drop` 的文件夹

art pipeline 走入口 A，链路是：

```
When Called by Art Pipeline
  → Build CDN Item from Art Pipeline  (Code)
  → List Texture Files                (Code)
  → Get Current Texture Files         (HTTP GET GitHub)
  → Prepare Texture Commits           (Code)
  → Summarize Texture Upload          (Code)
  → Commit Texture Files              (HTTP PUT GitHub)
  → Commit Texture Files One by One   (splitInBatches)
```

### 问题：Cocos 看不到生成的金币

`Build CDN Item from Art Pipeline` 的代码只产出 **texture + manifest** 条目：

```js
const textureRel = 'textures/' + base + '.png';
const hash = 'art-' + base + '-' + stamp;
manifestItem: { filename: textureRel, hash, kind: 'texture', url: permanentUrl, theme: ... }
```

它**没有**：

- 写 `cdn/memes/<asset_id>.json`
- 把条目加进 `cdn/memes/index.json`

而 Cocos 加载金币的路径是：

```
关卡 JSON → memeId → memes/index.json 查得到 → memes/<id>.json 的 textures 路径 → 加载图片
```

少了 meme json，图片即使躺在 `cdn/textures/` 也加载不出来。

### 已有的参考实现（必须复用，不要重写）

同一个工作流的**入口 B（meme 流程）** 已经完整实现了「写 meme json + 更新 index + 更新 manifest」。
关键节点：`Parse Meme Request` → `List Meme Files` → `Get Current Meme Files` → `Prepare Meme Commits` → `Commit Meme Files`。

`Prepare Meme Commits` 的核心逻辑（可作为蓝本）：

```js
// 从 GitHub 读现有 index / manifest（含 sha，PUT 时需要）
// parse 出 indexObj.memes 数组和 manifest.items 数组
const mi = indexObj.memes.findIndex((m) => m && m.id === p.memeId);
if (mi >= 0) indexObj.memes[mi] = p.brief;   // upsert
else indexObj.memes.push(p.brief);

function upsertItem(filename, kind) {
  const i = manifest.items.findIndex((it) => it && it.filename === filename);
  const row = { filename, hash: p.hashTag, kind };
  if (i >= 0) manifest.items[i] = Object.assign({}, manifest.items[i], row);
  else manifest.items.push(row);
}
upsertItem('memes/index.json', 'meme');
upsertItem('memes/' + p.memeId + '.json', 'meme');
upsertItem(p.texRel, 'texture');
manifest.version = Number(manifest.version || 0) + 1;
```

注意要点：

- GitHub Contents API 的 PUT 需要当前文件的 `sha`（已存在时），否则会 409
- 一次 commit 只能写一个文件，多个文件要 `splitInBatches` 逐个提交
- 内容需 `Buffer.from(str, 'utf8').toString('base64')` 后放进 `content`
- `manifest.version` 必须递增，否则游戏端可能不刷新

## meme json 的确切格式

必须长这样（字段名不能改）：

```json
{
  "id": "coin_gold_01",
  "behavior": "FreezeBehavior",
  "behaviors": ["FreezeBehavior"],
  "radius": 32,
  "textures": {
    "default": "textures/coin_gold_01.png",
    "idle":    "textures/coin_gold_01.png",
    "aim":     "textures/coin_gold_01.png",
    "shot":    "textures/coin_gold_01.png",
    "hitted":  "textures/coin_gold_01.png"
  }
}
```

约束：

- `id` 必须等于 `asset_id`（小写、只允许 `a-z0-9_-`，与现有 `base` 变量一致）
- `textures.*` 是**相对 `cdn/` 的路径**，不带前导 `/`，不写成绝对 URL
- 单张图时五个字段都指向同一张（游戏会在不同状态切换，缺字段会白屏）
- `behavior` 和 `behaviors` 两者都要给（不同版本读不同的）

### behavior 从哪来

不要硬编码。应该由 Sheet 的 `layer_type` 或额外的列决定。当前可用的 behavior 值（来自游戏代码）：

```
FreezeBehavior  FlashStepBehavior  BombBehavior
MudBehavior     MagnetBehavior     BlockerBehavior
```

如果 Sheet 里没有对应信息，就让它成为工作流里 `Config` 的一个可配置映射（例如 `behaviorByLayerType` 的 JSON），默认 `FreezeBehavior`。
**不要**要求用户去改 Google Sheet 的表结构。

### radius

默认 32（与现有 meme 一致）。如果 Sheet 的 `specs` 里能解析出尺寸，可按 `width/32` 推算；否则固定 32。

## 你要产出的东西

### 1. 修改后的子工作流 JSON

在 `CoinDuel — Google Drive → CDN Manifest` 的 **入口 A 路径**上，让它在写 texture 的同时也写 meme json：

```
Build CDN Item from Art Pipeline
  → List Art Pipeline Files          (新增 Code：列出要读的 3 个文件路径)
  → Get Current Art Pipeline Files   (新增 HTTP GET，逐个读 sha+content)
  → Prepare Art Pipeline Commits     (新增 Code：合并 index + meme json + manifest)
  → Commit Art Pipeline Files        (新增 HTTP PUT)
  → Commit Art Pipeline Files One by One  (新增 splitInBatches)
```

要求：

- 复用 `Prepare Meme Commits` 的 upsert 逻辑（可以复制改写，但行为必须一致）
- 保持幂等：同一 `asset_id` 重复发布时应该 **更新** 而不是追加
- 三个文件必须都写：`cdn/textures/<id>.png`、`cdn/memes/<id>.json`、`cdn/memes/index.json`、`cdn/manifest.json`（共 4 个）
- 保留原有的 texture 上传路径，不要破坏

### 2. 关卡引用（可选但推荐）

游戏里要「看到」这颗金币，关卡 JSON 必须引用它。给出方案二选一：

- **A**：n8n 自动往指定的 `cdn/levels/<levelId>.json` 追加一颗金币（需要配置 levelId 和坐标）
- **B**：说明如何用现有的 Blockly 编辑器手动放置（编辑器在 `docs/index.html`，有 `level_place` 积木，字段含 `memeId`）

选一个并说明理由。

## 必须遵守的约束

1. **不要改 Google Sheet 的列结构** —— 已有数据在用
2. **不要破坏 meme 流程（入口 B）** —— 那条已经能用
3. **不要硬编码 GitHub token** —— 用现有的 `Repo Config1` + credential 机制
4. **保持 `waitForSubWorkflow: true`** —— art pipeline 需要等发布完成才算成功
5. **仓库配置**：`owner=Meyyds34555343`, `repo=LiteProjects`, `branch=behavior-scratch`, `cdnPrefix=cdn`
6. **文件路径**：`cdn/textures/`、`cdn/memes/`、`cdn/levels/`、`cdn/manifest.json`
7. **jsDelivr 缓存 1–5 分钟**，说明这一点，不要让人以为即时生效

## 验收标准

改完之后，以下流程应该全部成立：

1. Sheet 里有一行 `asset_id = coin_gold_01`，`status` 改回 `Pending`
2. 往 Drive 的 `01_Raw_Upload` 丢一张合格的 `coin_gold_01.png`
3. n8n 执行全绿，无报错
4. GitHub 的 `behavior-scratch` 分支出现新 commit，包含：
   - `cdn/textures/coin_gold_01.png`（新增或更新）
   - `cdn/memes/coin_gold_01.json`（新增或更新）
   - `cdn/memes/index.json`（`memeId: coin_gold_01` 的条目存在且内容正确）
   - `cdn/manifest.json`（`version` 递增，`items` 里同时有 texture 和 meme 两条）
5. 等 5 分钟后，以下 URL 能返回正确内容：
   - `https://cdn.jsdelivr.net/gh/Meyyds34555343/LiteProjects@behavior-scratch/cdn/memes/index.json` → 含 coin_gold_01
   - `https://cdn.jsdelivr.net/gh/Meyyds34555343/LiteProjects@behavior-scratch/cdn/memes/coin_gold_01.json` → 格式如上
   - `https://cdn.jsdelivr.net/gh/Meyyds34555343/LiteProjects@behavior-scratch/cdn/textures/coin_gold_01.png` → 能显示图
6. Cocos Creator 打开 `CoinDuel2D/assets/Scenes/game.scene` → 预览 → 金币显示新图

## 交付格式

1. **完整的子工作流 JSON**（可直接导入 n8n）
2. **改动说明**：新增了哪些节点、每个节点做什么、为什么这样连
3. **GitHub Contents API 的关键代码**（读 sha、PUT 带 sha、base64 编码、409 处理）
4. **验证步骤**（对照上面 6 条验收标准，逐条说明怎么查）
5. **常见失败**：列出 3–5 种可能的报错和对应解法（例如 token 缺 Contents:Write、sha 过期导致 409、JSON 格式错导致游戏白屏）

## 不要做的事

- 不要重新设计整个工作流
- 不要引入新的第三方服务
- 不要把 token 写进代码
- 不要假设用户可以手动编辑 GitHub 文件（目标是全自动）
- 不要在没确认的情况下修改 `01_Raw_Upload` 之外的 Drive 结构
