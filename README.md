# 超合金钢盔鲸鱼娘（dsh-superalloy-whale-girl）

> DeepSeek Harness（DSH）的 Live2D 桌宠插件：把「报余额小鲸鱼」变成能甩、能撞、会掉盆、会连击的**超合金钢盔鲸鱼娘**。

模型来自 **L2D_library / 俱往矣铁盆鲸鱼**（Xnmk029，现已公开），跑在 **报余额小鲸鱼挂件 `dsh-whale-widget`** 上。
它不是一个新挂件，而是给小鲸鱼多了一个**形态**：同一只鲸、同一套气泡和余额，只是长得更钢、还能甩。

![碰撞分离](docs/img/split.png)

## 功能

- **两种形态**：贴图 ⇄ Live2D，主菜单「形态」一键切换，选择会记住。
- **不左右翻转**：Live2D 形态下穿过半区不再镜像，气泡 / 菜单 / 命中框都在原位。
- **惯性**：抓起来甩出去会继续滑行，撞窗口四边按 0.78 弹性反弹，速度掉到 320px/s 以下才吸附。
  拖到位停一下再松手**不会**被甩飞（速度只取最后 110ms，松手前静止 >60ms 视为不甩）。
- **撞击反馈**（按力度分级）：整页瞬震、冲击环、火花、边缘辉光，速度越快越狠。
- **钢盆会飞**：撞得够狠，钢盆从头上飞出去 —— 独立刚体、完全自由旋转、更轻更快、撞墙反弹；
  鲸鱼光头时发闷响，钢盆始终是钢管落地声。两者碰到就合体，合体是轻金属「叮」。
- **连击大数字**：每撞一下冒一个传奇网游风大数字（蓝 / 破纪录橙 + 火焰）。
- **菜单可调**：惯性、撞音、抖动、幅度、阈值、硬度、分离阈值。
- 没装报余额小鲸鱼时退回独立桌宠模式。

| 破纪录（橙 + 火焰） | 普通连击（蓝） |
| --- | --- |
| ![record](docs/img/combo-fire.png) | ![combo](docs/img/combo.png) |

![撞击反馈](docs/img/impact.png)

## 安装

在装有 **DSH Desktop** 的会话里让它装（`plugin_manager`）：

```text
请用 plugin_manager 的 install_bundle 安装 <本仓库/解压目录的绝对路径>
```

或者从 [Releases](https://github.com/moortneli4-ops/dsh-superalloy-whale-girl/releases/latest) 下载打好的包（`.zip` / `.tgz`）。装完 `Ctrl+R` 刷新页面。
`pet.js` 与音效是每次请求现读的 —— 改文件不用重装。

依赖：**必须装 `dsh-whale-widget`（报余额小鲸鱼）** 才能用形态切换和物理；
没有它时本插件会退化成一只独立的 Live2D 桌宠（可拖、可缩放、点它晃头）。

## 菜单（挂件自己的主菜单里）

| 行 | 作用 |
| --- | --- |
| 形态 | 切成贴图 / 切成 Live2D |
| 惯性 ☑ | 关掉 = 不甩出去，松手停在原地 |
| 撞音 ☑ | 撞击音效总开关 |
| 抖动 ☑ | 关掉 = 界面不震，只留冲击环/火花/辉光 |
| 幅度 0.2×–1.6× | 抖动幅度倍率 |
| 阈值 200–1600 | 多快的撞击开始抖 / 炸火花（px/s） |
| 硬度 0–1 | 钢盆音：越高越薄越脆 |
| 分离 1200–8000 | 撞多快钢盆甩飞出去；拉到最右（显示「关」）= 永不分离 |

## 素材来源与致谢

这个插件是站在两个开源项目肩膀上做的，素材来源如下：

### 1. 原生桌宠插件 —— 报余额小鲸鱼

- **DeepSeek Balance Whale Widget**（`dsh-whale-widget`） by [MeteorNOX](https://github.com/MeteorNOX)
- 仓库：<https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget>
- 许可：MIT
- 本插件挂载在它的挂件上、复用它的菜单样式与气泡、余额、拖动、吸附、按压等能力。
  它的按钮配色（深蓝 `#203170`）也直接成了连击数字和菜单的配色来源。

### 2. Live2D 模型 —— 俱往矣铁盆鲸鱼

- **L2D_library** by [Xnmk029](https://github.com/Xnmk029)
- 仓库：<https://github.com/Xnmk029/L2D_library>（**现已公开**）
- 模型：`俱往矣铁盆鲸鱼`（钢盆小鲸鱼）
- 许可：**GPLv3-NC Custom License**（GPL-3.0-NC-CUSTOM-1.0）——
  允许非商业使用、修改与再分发，衍生作品需沿用同款许可；**商业使用需另行取得作者书面授权**。
  全文见上游仓库 LICENSE，也在本仓库 [LICENSE](LICENSE) 中随附。

模型分发页原文（下载镜像与作者的话）：

> 模型现已开源在 github.com/Xnmk029/L2D_library
> 蓝奏下载 https://wwbol.lanzout.com/iUc434hcqtwb 密码:4na3
> Gdrive https://drive.google.com/file/d/1OD_s-U2cichI7J3vptDIm67P5Yp4-g69/view?usp=drive_link
> 模型制作全部经手甲级战犯 @瓜Po 与主包没有任何关系
> 不过我们小达真是可爱呢

**模型制作：@瓜Po** —— 上句为模型作者原话，照录不改。

### 3. 其他

- [Live2D Cubism Core](https://www.live2d.com/) —— 按 Live2D Proprietary Software License 作为「Redistributable Code」随附
- [pixi.js](https://github.com/pixijs/pixi.js) (MIT) 与 [pixi-live2d-display](https://github.com/guansss/pixi-live2d-display) (MIT)
- 撞击音效由本插件用 numpy 合成，钢管落地音来自用户提供的素材（已剪掉前导静音）

## 目录

```
index.js             Host 插件：注册 /l2d-pet/* 路由（模型、音效、运行时）+ 页面注入
cordis.patch.yml     bundle 挂载声明
assets/pet.js        前端运行时（挂载、形态切换、物理、撞击反馈、音效）
assets/basin.png     分离时飞出去的钢盆贴图（从模型渲染帧抠出）
assets/vendor/       PIXI 6 + Live2D Cubism Core + pixi-live2d-display(cubism4)
assets/model/        模型（moc3 / 纹理 / 物理 / 表情）与改写后的 model3.json
assets/sfx/          5 个钢盆撞击 + 钢管落地 + 轻声闷响
locale/              插件标题与说明
docs/DETAIL.md       实现细节、已知限制、每个版本的改动原因
docs/img/            README 用的截图
icon.svg             插件图标
```

## 模型改动

- 文件名改为 ASCII（`whale.*`），避免 URL 编码踩坑；
- `model3.json` 补了 `Expressions`（head / basin / mark）与 `Groups.EyeBlink`、`Groups.LipSync`
  （原文件这两处为空，模型自己不会眨眼）；
- 画布 1280×1280 而角色只占中间一块，运行时会按可见 drawable 顶点自动裁剪贴合。

## 许可

- 本插件代码与上述模型同属衍生作品，沿用上游 **GPLv3-NC Custom License**（见 [LICENSE](LICENSE)）：
  非商业使用自由，商业用途需取得原作者书面授权。
- 第三方组件各自保留原许可（见上）。
- 这是一个粉丝向的非商业项目，与 DeepSeek、Live2D Inc.、MeteorNOX、Xnmk029 均无隶属关系。
