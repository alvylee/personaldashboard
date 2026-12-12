# 零基础部署指南：Public 仓库免费托管 + 全链路保密运行

无需购买云服务器，不需要懂 Linux 运维。利用 **Public 仓库 + GitHub Pages** 实现 0 费用托管，同时通过 **GitHub Actions Secrets + Private GitHub Gist** 把你的目标网站、Cookie、待办和打卡记录彻底隔离在仅你本人可见的私密空间中。

---

## 隐私边界说明（为什么 Public 仓库也安全？）

- **公开仓库中只有**：通用前端网页代码、RSS 订阅源列表、以及匿名槽位配置（`service_1`、`service_2`）。
- **加密在 GitHub Secrets 中**：你的目标签到网址、服务备注名、cURL/Cookie、通知 Webhook，任何人无法查看明文。
- **仅存在你的 Private Gist 中**：你的每日待办、文章已读/收藏记录、以及真实的打卡服务状态和 30 天历史日志。
- **GitHub Actions 公开日志中**：`daily-checkin.yml` 只会打印 `[run_checkins] service_1: status=success (details saved privately)`，**不打印任何域名、服务名或响应内容**，也**不会向公开仓库提交任何打卡记录**。
- **网页端访问锁定**：外人打开你的 GitHub Pages 网址时，打卡板块默认处于 **🔒 私密锁定** 状态，只有你自己在右上角填入个人 Token 后才会解锁展示。

---

## 第 1 步：推送代码到你的 Public GitHub 仓库

在 GitHub 新建一个公开仓库（例如 `personaldashboard`），在本地项目目录运行：

```bash
git remote set-url origin https://github.com/你的用户名/personaldashboard.git
git push -u origin main
```

---

## 第 2 步：开启 GitHub Pages（免费网站托管）

1. 打开仓库页面 → **Settings** → 左侧 **Pages**。
2. 在 **Build and deployment** 下：
   - **Source** 选择 `Deploy from a branch`
   - **Branch** 选择 `main`，右侧目录选择 `/docs`
   - 点击 **Save**
3. 等待约 1 分钟，刷新页面即可看到你的专属网址：`https://你的用户名.github.io/personaldashboard/`。

---

## 第 3 步：开启 GitHub Actions 写入权限（仅用于更新信息流）

1. 进入仓库 **Settings** → 左侧 **Actions** → **General**。
2. 滚动到底部 **Workflow permissions**，选中 **Read and write permissions** 并保存（用于每 2 小时自动更新信息流文件 `docs/data/feeds.json`；打卡任务本身只有只读权限，不会写公开仓库）。

---

## 第 4 步：生成 Personal Access Token 并一键初始化私密同步

1. 打开 GitHub 右上角头像 → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens (classic)**。
2. 点击 **Generate new token (classic)**，勾选以下 **3 项权限**：
   - `repo`
   - `workflow`
   - `gist`
3. 复制生成的 Token。
4. 打开你的个人每日入口网站，点击右上角 **⚙️ GitHub 连接**：
   - 核对 **GitHub 用户名** 与 **仓库名**，填入刚才复制的 **Token**
   - 点击 **测试连接** 确认成功
   - 点击 **一键初始化私密 Gist 并同步 Actions Secrets**（系统会自动创建 Private Gist，并加密写入 `SYNC_GIST_ID` 和 `SYNC_GIST_TOKEN` 到仓库 Secrets）
   - 点击 **保存设置**

---

## 第 5 步：在网页后台加密配置自动签到服务

推荐优先使用 **cURL（HTTP 模式）**，执行快且最稳定：

1. 在 Chrome 浏览器打开并登录你的目标签到网站。
2. 按 `F12`（Mac 为 `Cmd + Option + I`）打开开发者工具 → 切换到 **Network（网络）**。
3. 在网页上手动点击一次「签到」按钮，在 Network 列表找到对应请求 → 右键 → **Copy** → **Copy as cURL (bash)**。
4. 回到你的每日入口网站 → 切到 **打卡与凭据** 标签页：
   - 填写 **服务备注名称**（会一起加密存进 Secret，仅你本人可见）
   - 粘贴 cURL 到「方式一：粘贴 cURL」输入框
   - 点击 **加密并保存到 GitHub Secrets**
5. 点击上方 **立即测试打卡**，等待 20~60 秒后点击 **刷新私密日志**，即可看到仅属于你自己的签到记录！

> 如果某个网站没有独立的签到接口，也可切换到「方式二：仅粘贴 Cookie（浏览器自动点击）」，填入目标页面 URL 和登录 Cookie 即可。
