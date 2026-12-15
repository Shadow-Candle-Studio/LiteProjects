# Help! Shit Happens! — 2D 软体物理白盒原型

Cocos Creator **3.8.8** 工程。目前里面是一个可玩的**白盒物理原型**，用来验证策划案里最难的那部分：

> 2D 肠道 + 按硬度形变的屎 + 一块切成两块 + 遇到水逐渐变软断开

美术、关卡、图鉴等一切都没做 —— 这是刻意的。

---

## 怎么跑

1. 用 **Cocos Creator 3.8.8** 打开本目录（`ShitHappens`）。
2. 双击 `assets/scene/main.scene`（`settings` 里已把它设为当前场景，通常打开就是）。
3. 点预览（▶）。

首次打开会重新导入资源，稍等一会儿。

### 操作

| 操作 | 效果 |
|---|---|
| **按住肠壁或肠腔里拖动** | 手形光标抓住肠子并朝拖动方向施力（拉/推/弯）；贴壁时还能撑大或压扁该处管腔 |
| **按住底部按钮** | 用力（PUSH），括约肌松开 |
| 松开 | 停止用力 |

**玩法验证点**：肠道自己会下垂；把肠子拖到合适的位置/角度、按住用力 → 括约肌打开、粪便排出，途中被挤扁的软便会被压断成多块。

全部排出后 0.9 秒自动进入下一位病患。

> 肠道是**两条约束**叠出来的：相邻节点距离约束（不可伸缩）+ 隔一个节点的抗弯约束
> （含最大偏转角 30°），两端钉在入口 A 和肛门 B。手的作用是给中心线节点施加弹簧力，
> 手在肠腔内还是腔外用按下瞬间的 `side` 区分。

---

## 目录结构

```
assets/
  scene/main.scene            极简场景：只有场景根 + 一个挂脚本的空节点
  Scripts/
    ShitHappensProto.ts       主组件：运行时搭 Canvas/相机/渲染/输入/游戏循环
    core/                     纯 TS 物理核心（零 cc 依赖）
      pool.ts                 粒子池（SoA，Float32Array）
      constraints.ts          XPBD 距离约束 + 应力跟踪
      chunk.ts                便便块：形状匹配 / 塑性 / 折断切分
      tube.ts                 肠道：受重力的物理链（距离/抗弯/最大转角约束）+ 手施力 + 投影
      world.ts                总装配：子步循环 / 湿润度 / 折断 / 计分
      geom.ts                 凸包（仅用于出图）

proto-core/                   同一份核心的 Node 可运行版本（跑基准和回归用）
tools/                        生成与校验脚本
docs/
  Shit_Happens.md             策划与技术全案（原始）
  Tech_Selection.md           技术选型报告（结论 + 风险 + 排期）
```

### 为什么场景是空的

`main.scene` 里只有一个挂 `ShitHappensProto` 的节点，**Canvas、相机、所有绘制层都在组件 `onLoad` 里运行时创建**。

这么做的好处：

- 不依赖任何美术资源 / 材质 / 贴图 → 对微信小游戏 4MB 首包零压力；
- 换引擎小版本、换分辨率、换屏幕方向都不用重搭节点树；
- 场景文件只有 9 个对象，被手工改坏的概率极低。

另外组件里带了一个**兜底自引导**：如果 `main` 场景里没有挂这个组件（比如你新建了场景来试），启动后会自动补一个。它只是保险，不是主路径。

---

## `core/` 是生成出来的

权威实现是 `proto-core/src/`，`assets/Scripts/core/` 是同步生成的副本。原因很实际：

- Node 直接跑 `.ts` 要求 import 带 `.ts` 扩展名；
- Cocos 的 TS 工程要求 import **不带**扩展名。

所以改物理逻辑请改 `proto-core/src/`，然后：

```powershell
node tools/sync-core.mjs
```

---

## 工具脚本

```powershell
# 同步物理核心到 Cocos 工程
node tools/sync-core.mjs

# 重新生成 assets/scene/main.scene
node tools/build-scene.mjs

# 校验场景结构（__id__ 完整性、组件双向引用、uuid 能否解码回脚本）
node tools/validate-scene.mjs

# 上传前体检：检查「即将提交的文件集合」能否在别的机器上 clone 后正常打开
node tools/preflight.mjs

# 物理核心的回归 + 性能基准（不需要打开 Creator）
cd proto-core
node demo.ts        # 360 帧演示，输出 out/report.txt
node bench.ts       # 粒子数 → 每帧耗时
node tools/../tools/render_frames.py   # 需要 python + Pillow
```

类型检查（用 Creator 自带的 tsc，避免额外装依赖）：

```powershell
# 把下面的路径换成你自己的 Cocos Creator 安装目录
$creator = "<Creator 安装目录>"
node "$creator\resources\resources\3d\engine\node_modules\typescript\lib\tsc.js" `
     --noEmit -p tsconfig.json --skipLibCheck
```

> `--skipLibCheck` 是必须的：`cc.d.ts` 自身在 ES2015 lib 下有一批上游报错，和项目代码无关。
> 注意 `tsconfig.json` extends 的是 `./temp/tsconfig.cocos.json`，那是 Creator 首次打开工程时才生成的，
> 所以新 clone 下来要先开一次 Creator 才能跑 tsc。

---

## 这一版做了什么 / 没做什么

**做了**

- 肚子（容器）：圆角矩形腔体，A（顶边入口）和 B（底边肛门）是墙上的两个开口，墙在开口处断开
- 肠道：5 层蛇形盘绕（行距 2.8 / 管径 1.6），静止形态由「圆角矩形 → Chaikin → 弧长等距重采样」得到
  - 距离约束不可伸缩 + 抗弯约束 + 最大偏转角 34°（防自相交）+ 曲率钳制管径
  - 重力全部关闭（`DEFAULT_CFG.gravity = 0`）
  - 容器壁约束：肠壁不许穿出肚子（开口处豁免）
- 手形光标：按住肠壁或肠腔拖动，弹簧把中心线节点往手的位置拉；
  **力沿弧长用高斯权重摊在一段连续节点上**（不是按欧氏距离），所以形变平滑、不会蹦出折角，
  也不会误抓到相邻层；手贴壁还能改该处管腔半径（内壁外顶=鼓起，外壁内按=瘪下）
- 便便：PBD 距离约束 + 2D 极分解形状匹配，硬度→刚度、可塑度→塑性
- 折断：最大拉应变 → 垂直切平面断边 → 连通分量拆成多块
- 遇水软化：湿润度标量场 + 约束图扩散 + 脆性阈值随湿度下降
- 阻力不写公式，由管壁几何 + 库仑摩擦自然涌现
- 体力条、括号肌开合、多波病患

**没做**

- 气团（屁）的压缩 / 爆冲
- 真正的流体（LIQUID 目前只是更软的软体）
- 块与块之间的自碰撞
- 关节拖拽 IK（现在是"拖屏幕调姿势"的抽象代理）
- 渲染是 `Graphics` 白盒（正式版要换成动态 Mesh + 材质）
- 美术、音效、UI、图鉴、存档、广告/内购

已知限制与后续方案见 [docs/Tech_Selection.md](docs/Tech_Selection.md)。

---

## 对原工程做的改动

- 设计分辨率从 `960×640` 改为 **`750×1334`（竖屏）** —— 肠道是纵向的，小游戏也以竖屏为主。
- **删除了 helloWorld 模板的 3D 资源**：`assets/material/`、`assets/model/`、`assets/skybox/` 及其 `.meta`。
- `assets/scene/main.scene` 整个重写（保留原 uuid，所以 `settings/v2/packages/scene.json` 里的当前场景指向仍然有效）。
- `tsconfig.json` 增加 `exclude`，把 `proto-core/` 挡在 Cocos 的 TS 工程之外。
