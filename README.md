# 个人每日入口（Personal Daily Hub）

一个**完全免费托管在 GitHub 上、且全链路隐私隔离**的个人每日主页：即使使用 Public 仓库免费开启 GitHub Pages，所有个人隐私信息（目标签到网址、服务名称、Cookie/cURL、每日待办、打卡记录）也全部加密存储在 **GitHub Secrets** 与你的 **Private Gist** 中，公开仓库及公开日志不留存任何敏感痕迹。

## 核心功能

- **精选信息流聚合**：
  - 支持任意 RSS / Atom 订阅源（已内置少数派、阮一峰、Simon Willison、爱范儿、Hacker News Best、Lobsters 等示例源，可在 `config/feeds.json` 自由增删）。
  - 内置社区榜单抓取：GitHub Trending、Hacker News、V2EX 热门、Reddit 精选。
  - 支持分类筛选、全文搜索（快捷键 `/`）、已读/未读状态与文章收藏。
- **轻量每日待办**：
  - 支持「每日重复任务」（每天自动重置并统计连续坚持天数 `🔥`）与「一次性待办」（支持 P1/P2/P3 优先级与标签）。
  - 提供近 14 天完成热力图；本地 `localStorage` 开箱即用，配置 GitHub Token 后自动同步至你的 **Private GitHub Gist**。
- **全链路保密自动打卡与凭据托管**：
  - 公开代码仓库只保留匿名槽位（`service_1`、`service_2`），不包含任何真实网站域名或服务名称。
  - 每天北京时间 `00:05` 后随机延迟 `1~25` 分钟自动执行（手动测试可跳过延迟）。
  - 网页端内置「凭据 / Cookie 托管与管理」：填入服务备注名，直接粘贴 Chrome 复制的 **cURL 命令**或 **目标网址 + Cookie**，在浏览器本地使用 GitHub 公钥（libsodium Sealed Box）加密写入仓库 Secrets。
  - 打卡结果与 30 天记录**仅写入你的 Private Gist（`daily_hub_checkins.json`）**，不向公开仓库提交任何打卡记录；公开 Actions 日志仅输出匿名槽位 ID 与状态码。
  - 未配置 Token 访问网页时，打卡状态与日志自动处于「🔒 私密锁定」状态，仅你本人填入 Token 后解锁查看。
  - 安全合规：若目标页面触发 CAPTCHA / Cloudflare Turnstile 等人机验证，会自动中止并标记为「需人工验证」，绝不绕过人机验证。

## 目录结构

- `docs/` — 静态前端页面与信息流快照（由 GitHub Pages 直接托管）
- `config/` — 信息源配置 (`feeds.json`) 与匿名打卡槽位配置 (`checkins.json`)
- `scripts/` — 信息流抓取脚本、通用私密打卡脚本与本地预览服务器
- `.github/workflows/` — GitHub Actions 定时抓取与私密打卡工作流
- `tests/` — 离线单元测试

## 本地预览（可选）

```bash
python3 scripts/dev_server.py
```

浏览器访问：`http://127.0.0.1:8000`

运行离线测试：

```bash
python3 -m unittest discover -s tests -v
```

## 免费部署与保密配置指南

查看零基础图文步骤：[DEPLOY_GUIDE.md](DEPLOY_GUIDE.md)。
