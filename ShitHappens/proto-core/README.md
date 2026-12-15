# proto-core — 肠道软体物理原型

**零引擎依赖的纯 TypeScript 原型**，用来回答一个问题：

> 策划案要的「2D 肠道 + 按硬度形变的屎 + 一块切两块 + 遇水变软断开」，
> 在纯 JS 里到底能不能跑、跑多快？

结论：能跑，而且很便宜。详见 [../docs/Tech_Selection.md](../docs/Tech_Selection.md)。

---

## 快速开始

Node 24 原生支持直接执行 `.ts`（类型擦除），**不需要安装任何依赖、不需要编译**。

```bash
cd proto-core
node demo.ts                        # 360 帧完整演示
node bench.ts                       # 性能基准
python tools/render_frames.py       # 把帧序列画成 PNG + 联系表
```

想要逐帧诊断：

```powershell
$env:DIAG='1'; node demo.ts
```

输出：

- `out/report.txt` — 断裂事件、耗时、最终状态
- `out/frames.json` — 每帧完整几何（管道中心线、半径、每块凸包、约束与应变、湿润度）
- `out/frames/*.png`、`out/contact_sheet.png` — 视觉验证

---

## 它实现了什么

| 能力 | 位置 | 做法 |
|---|---|---|
| 肚子容器 | [src/container.ts](src/container.ts) | 圆角矩形腔体，sign 距离查询 + A/B 两个开口 + 可渲染边界折线 |
| 肠道（5 层蛇形盘绕） | [src/tube.ts](src/tube.ts) | 由静止折线做 Chaikin + 弧长等距重采样；距离/抗弯/最大偏转角 34° 约束；重力为 0 |
| 手形光标施力 | [src/tube.ts](src/tube.ts) / [src/world.ts](src/world.ts) | 沿弧长高斯摊开的弹簧力（平滑形变）；手贴壁时改该处管腔半径（内壁外顶 / 外壁内按） |
| 肠壁不出肚子 | [src/world.ts](src/world.ts) `confineToBelly` | 中心线节点到容器壁的距离不得小于管径（开口处豁免） |
| 便便形变 | [src/chunk.ts](src/chunk.ts) | PBD 距离约束 + 2D 极分解形状匹配；`hardness`→刚度，`deformability`→塑性 |
| 移动 + 旋转 | [src/chunk.ts](src/chunk.ts) | 形状匹配一步给出最佳刚体变换 |
| 一块切两块/多块 | [src/chunk.ts](src/chunk.ts) `splitChunk` | 最大拉应变 → 垂直切平面 → 断边 → 连通分量 → 多块 |
| 遇水变软断开 | [src/world.ts](src/world.ts) `updateWater` | 湿润度标量场 + 约束图 Jacobi 扩散 + 硬度下降 + 脆性阈值随湿度下降 |
| 阻力随角度变化 | 同上（无公式） | 几何涌现：收窄/弯曲 → 法向挤压力 → 库仑摩擦 |
| XPBD 求解器 | [src/constraints.ts](src/constraints.ts) | 带柔度（compliance）的距离约束，含应力跟踪 |

---

## 文件

```
src/pool.ts         SoA 粒子池（Float32Array，热路径零分配）
src/constraints.ts  XPBD 距离约束集合
src/chunk.ts        便便块：形状匹配 / 塑性 / 折断切分
src/tube.ts         受重力的肠道物理链：距离/抗弯/最大转角约束 + 手施力 + 投影 + 摩擦
src/world.ts        总装配：子步循环、湿润度、折断、计分
src/geom.ts         凸包与偏移，仅用于出图
demo.ts             演示场景（含极分解自检）
bench.ts            性能基准
tools/render_frames.py  帧序列 → PNG
```

---

## 自检

`demo.ts` 开头会跑一条数值自检：把一坨便便旋转一个已知角度，检查形状匹配的 2D 极分解能不能还原出同一个角度。

```
[自检] 极分解旋转角误差 = 2.650e-8 rad
```

误差在 1e-8 量级说明公式和符号推导是对的。**这类数学如果符号搞反，现象只是"偶发翻转"，极难靠肉眼发现** —— 所以留了这条断言。

---

## 性能

```
substeps=4 iterations=3  dt=1/60（括约肌闭死 + 关闭回收 = 最坏情况，计数恒定）
      块数      粒子      约束     ms/帧   µs/粒子
        4        64        80     0.050      0.77
       16       172       320     0.164      0.96
       64       604      1280     0.639      1.06
```

单粒子成本 ≈1.0 µs/帧，随规模线性 —— 没有隐藏的 O(n²)。
实际游戏一屏 8~16 块（≈200 粒子）→ **≤0.2 ms/帧**（桌面）。

> 移动端小游戏 JS 经验上比桌面 Node 慢 5~8 倍，取 6 倍估算，
> 604 粒子也只有 ≈3.8 ms/帧，远低于 16.7 ms 的帧预算。

---

## 移植到 Cocos 时要注意

1. **`src/` 里没有任何 `cc` 依赖** —— 整体拷进 `assets/Scripts/core/` 即可，保持不引入引擎类型，这样它还是能在 Node 里跑单测。
2. 渲染用 `utils.MeshUtils` 创建动态 `Mesh` + `MeshRenderer` + 正交相机（**不要**碰 `MeshRenderData`，v3.5 起已废弃）。
3. 热路径零分配：`objects` 一律预分配，切分时只做 `Int32Array` 分区。
4. 固定步长 `1/60`，4 substeps × 3 iterations 是验证过的甜点。
5. 折断判定用**应变** `|len-rest|/rest`，与尺度无关，换分辨率不用重调阈值。

---

## 已知简化（正式工程需要补）

- 气团（屁）只有接口位置，没有实现压缩/爆冲
- 液体（LIQUID）目前只是更软的软体，没有真正的流体喷射
- 没有自碰撞（块与块之间不互斥），靠管道约束兜底
- 视觉是凸包 + 半径外扩，正式版应该用每块自己的动态网格 + 材质
