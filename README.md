# AdKiller

## 项目说明

本规则仅用于个人自用。早期参考了 [Cats-Team/AdRules](https://github.com/Cats-Team/AdRules) 的分类思路，并结合个人使用场景进行定制化筛选、AST 语法转换与分层编译。

项目通过 GitHub Actions 每日自动构建，并以孤儿提交方式发布至 `release` 分支（保持仓库体积精简），构建完成后自动将各产物实时规则数与文件大小回写至发布页文档。

主要面向以下使用环境：

- **PC 端：** uBlock Origin（Firefox / Brave）、uBlock Origin Lite（Chrome / Edge MV3）、桌面端 AdGuard
- **移动端：** AdGuard for Android、Via / Vivaldi / X Browser / Alook 等轻量浏览器
- **DNS 层：** AdGuard Home、软路由 DNS、系统 Hosts

### 使用建议

- **PC 端 uBlock Origin（完整版）：** 直接订阅 **AdKiller**（`filter.txt`）。产物已自动剔除 uBO 非受信任源语法（`$uritransform`、`$urlskip`、`$replace`、`+js(trusted-*)`），无需手动修改高级设置 `trustedListPrefixes` 即可零报错加载。
- **Chrome / Edge 端 uBlock Origin Lite（MV3）：** 安装后将过滤模式调至 **Optimal（最优）** 或 **Complete（完整）**，并在扩展详情页开启 **允许用户脚本**；保留内置基础规则，仅额外导入 **AdKiller-uBOL**（`filter-ubol.txt`）补齐国内网页去广告规则，避免触发 MV3 动态规则数量上限。
- **移动端 AdGuard：** 推荐订阅 **AdGuard-DNS + AdGuard-Element** 组合；如果不启用 DNS 过滤模块，仅订阅 **AdGuard** 综合规则即可。
- **AdGuard Home 等 AdBlock 语法 DNS 服务端：** 推荐优先订阅 **AdGuard-DNS**，内置反转域名 Trie 子域名压缩及严格父域覆盖下的 `@@` 放行例外，误杀率更低。
- **纯域名 DNS / 代理分流：** 请使用 **DNSFilter**（`dns.txt`）。
- **系统 Hosts / AdAway：** 请使用 **Hosts**（保留完整精确子域名；Windows 用户若遇到解析卡顿，建议关闭 `Dnscache` 服务或改用 DNS 方案）。

---

## 规则订阅

<!-- STATS:START -->
> 最后更新时间：`2026-12-19 04:18:48 (GMT+8)`

| 名称 | 适用场景与特点 | 规则数 | 文件大小 | 订阅链接 |
| :--- | :--- | ---: | ---: | :---: |
| **AdGuard** | 推荐用于移动端 AdGuard，含网络、元素与白名单综合规则，经 AST 自动转换。 | 130,193 | 7.00 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/adguard.txt) |
| **AdKiller** | 推荐用于 PC 端浏览器（uBlock Origin、桌面端 AdGuard 等完整引擎）。 | 215,704 | 7.21 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/filter.txt) |
| **AdKiller-Lite** | 推荐用于移动端轻量浏览器（Via、Vivaldi、X Browser、Alook 等），仅保留基础 CSS 与通用网络修饰符。 | 47,913 | 1.71 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/filter-lite.txt) |
| **AdKiller-uBOL** | 专供 uBlock Origin Lite (MV3) 外部订阅的轻量中文增量规则，已剔除非受信任源语法与 MV2 修饰符。 | 17,750 | 550.5 KB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/filter-ubol.txt) |
| **AdGuard-DNS** | 推荐用于 AdGuard Home 及 AdGuard DNS 模块，AdBlock 语法，含子域名压缩与 `@@` 例外放行。 | 272,816 | 6.20 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/adguard-dns.txt) |
| **AdGuard-Element** | 适用于 AdGuard 内容拦截模块，含元素隐藏、脚本注入及 `$elemhide` 例外，建议搭配 AdGuard-DNS 使用。 | 66,686 | 4.79 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/adguard-element.txt) |
| **DNSFilter** | 纯域名格式，适用于仅支持域名列表的路由器 DNS / 代理分流工具。 | 271,770 | 5.40 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/dns.txt) |
| **Hosts** | 标准 `0.0.0.0` 格式，保留完整精确子域名，可直接替换系统 Hosts 文件。 | 282,964 | 7.85 MB | [订阅](https://raw.githubusercontent.com/Luphraim/AdRules/release/hosts) |
<!-- STATS:END -->

---

## 上游规则清单

所有上游源均声明在 [`config/sources.json`](./config/sources.json) 中。**浏览器规则与 DNS 规则默认解耦**（避免将数十万条路由器级域名灌入移动浏览器），仅全局白名单与本地自定义规则跨全端生效。标注 `uBOL` 的轻量中文源会同步编译进 `filter-ubol.txt`。

| 组分类 | 分发目标 | 包含的核心规则库 |
| :--- | :--- | :--- |
| **UBLOCK 专属** | `filter.txt` | - `uBlock filters` 官方预编译版：Base、Badware、Privacy、Quick-fixes、Unbreak、Cookies、Annoyances-Others、Link Shorteners<br>- `ClearURLs for uBO`（去除 URL 追踪参数）<br>- `LegitimateURLShortener` |
| **ADGUARD 专属** | `adguard.txt`<br>`adguard-element.txt` | - `AdGuard Android` 优化通道：Base (`2_optimized`)、Annoyances (`14_optimized`)、URL Tracking (`17_optimized`)、Chinese (`224_optimized`)<br>- *注：已移除体积过大的 `Tracking 3`，建议在客户端开启内置跟踪保护* |
| **通用 ABP 桌面端** | `filter.txt`<br>`filter-ubol.txt` *(按标记)* | - `halflife-list`：`ad-pc`、`ad-edentw`（防反广告拦截）<br>- 乘风通用过滤规则：`xinggsf/rule` *(uBOL)* |
| **通用 ABP 移动端** | `filter.txt`<br>`adguard.txt`<br>`filter-lite.txt`<br>`filter-ubol.txt` *(按标记)* | - `halflife-mobile`<br>- `ADgk`（坂本大佬）*(uBOL)*、百度超级净化 *(uBOL)*<br>- 大萌主去盗版站广告 *(uBOL)*、去 APP 下载广告规则 *(uBOL)*<br>- `uBlock filters - Mobile`<br>- `AWAvenue-Ads-Rule`（秋风广告规则）*(uBOL)* |
| **DNS 层级规则** | `adguard-dns.txt`<br>`dns.txt`<br>`hosts` | - `AWAvenue-Ads-Rule`（秋风广告规则）<br>- `anti-AD`<br>- `AdGuard DNS` 优化版 (`15_optimized`)<br>- `HaGeZi Light`（低误杀国际基础库）<br>- `SmartTV-AGH`<br>- `HostsVN (adservers-all)` |
| **全局白名单** | 全端生效<br>`filter-ubol.txt` *(按标记)* | - `AdGuard Chinese Allowlist` *(uBOL)*<br>- `GOODBYEADS allow`<br>- `LWJ's white list` *(uBOL)* |
| **本地自定义** | 全端按语法兼容路由 | - `rules/mod/static.txt`：自行维护的补充拦截、元素与 `@@` 放行规则 |

---

## 本地开发与构建

### 环境要求

- Node.js 22+
- npm

### 常用命令

```bash
# 1. 安装依赖（@adguard/hostlist-compiler 与 @adguard/agtree）
npm install

# 2. 运行单元测试（覆盖 Trie 裁剪、!#if 预处理、Hosts 精确提取与 AST 分流）
npm test

# 3. 执行完整构建（8 份产物及带实时统计的 README.md 输出至 dist/）
npm run build

# 4. 本地调试编译逻辑：复用 .cache/sources 缓存，无需重复下载
USE_CACHE=1 FORCE_BUILD=1 npm run build

# 5. 大幅精简上游源后首次构建，跳过 25% 环比骤降熔断检查
FORCE_BUILD=1 npm run build

# 6. 网络较慢时可手动降低下载并发数（默认 4）
DOWNLOAD_CONCURRENCY=2 npm run build
```

### 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `config/sources.json` | 上游订阅源、核心源标记（`required`）、`ubol` 增量标记、并发超时与熔断阈值配置。 |
| `rules/mod/static.txt` | 唯一的本地自定义规则入口，支持纯域名、网络规则、元素隐藏与 `@@` 白名单，构建时自动按语法路由。 |
| `rules/title/` | 8 份产物的规则头模板，其中 `hosts` 使用 `#` 注释，其余使用 `!` 注释。 |
| `src/build.mjs` | 主入口：编排下载、双引擎编译、熔断校验、写出 8 份规则文件并自动回写 `dist/README.md`。 |
| `src/lib/` | 核心模块：流式下载器（含 CDN 兜底与本地缓存）、`!#if` 预处理器、反转域名 Trie、DNS / 浏览器双编译器与熔断器。 |
| `test/compiler.test.mjs` | 基于 `node:test` 的核心规则编译与回归测试套件。 |
| `.github/workflows/autoupdate.yml` | 每日北京时间 `00:00`（UTC `16:00`）自动测试、构建，并在规则发生实质变动时孤儿推送至 `release` 分支。 |

---

## 更新日志

- **2023.6.14：** AdGuard for Android 更新 4.0 稳定版，建议开启「烦人元素拦截」并将跟踪保护设为「高」，精简相应重复上游规则。
- **2024.8.8：** AdGuard for Android 因耗电、网络延迟等因素不再作为主力使用，转为随缘巡检上游规则有效性。
- **2025.2.25：** 巡检上游规则有效性，更新合并去重脚本。本仓库仅负责上游规则的编译与去重，具体网站误杀或漏拦建议优先向对应上游仓库反馈。
- **2026.1.30：** 重构规则分类与合并脚本，修复高级网络规则丢失问题，优化产物体积。
- **2026.12.13：** 架构全面升级为 **Node.js + `@adguard/hostlist-compiler` + `@adguard/agtree`** 双引擎流水线：
  - **上游重构与瘦身：** 移除停更源与重复套娃源，uAssets 切换至官方预编译 CDN，AdGuard 切换为 Android 优化通道并移除超大的 `Tracking 3`；解耦浏览器端与 DNS 端，引入 `HaGeZi Light` 与秋风规则，清理整合 `rules/mod/static.txt`。
  - **AST 级编译与 uBOL 适配：** 浏览器端引入 AST 语法解析、`!#if / !#elif` 条件编译与跨引擎语法转换；全量剔除 uBO 非受信任源语法（`$uritransform`、`$urlskip`、`$replace`、`+js(trusted-*)`）；新增专供 MV3 uBlock Origin Lite 的轻量中文增量产物 `filter-ubol.txt`。 - **DNS / Hosts 分层优化：** DNS 端采用反转域名 Trie 树父子去重并自动补齐严格父域覆盖下的 `@@` 子域例外；Hosts 独立执行精确提取，自动消解 `$badfilter` 且保留完整子域名。
  - **工程化与发布保护：** 下载器升级为流式空闲超时 + jsDelivr CDN 自动兜底 + `USE_CACHE=1` 本地缓存；接入单元测试、核心源/25% 骤降熔断保护，并自动将实时规则数与文件大小回写至发布页 `README.md`。

---

## 推荐项目

以下推荐一些活跃且高质量的广告过滤规则项目：

1. [HaGeZi's DNS Blocklists](https://github.com/hagezi/dns-blocklists)
2. [AWAvenue-Ads-Rule（秋风广告规则）](https://github.com/TG-Twilight/AWAvenue-Ads-Rule)
3. [anti-AD](https://github.com/privacy-protection-tools/anti-AD)
4. [Cats-Team / AdRules](https://github.com/Cats-Team/AdRules)
5. [halflife-list](https://github.com/sbwml/halflife-list)
6. [217heidai / adblockfilters](https://github.com/217heidai/adblockfilters)