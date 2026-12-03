# 创业板观察 PWA

这是一个手机优先、可安装到主屏幕的研究仪表盘。数据只用于观察创业板指数、PE、PB、股债利差、120 日乖离和吸引力历史分位，不连接证券账户。

## 本机直接运行

```powershell
..\.tools\python3.exe .\update_data.py --offline
..\.tools\python3.exe .\serve.py
```

浏览器打开 `http://127.0.0.1:8080`。如果手机和电脑在同一 Wi-Fi，按启动时打印的 `Phone` 地址在手机浏览器打开，再选择“添加到主屏幕”。

`serve.py` 在页面打开或点击刷新时请求 `/api/refresh`。服务器最多每 15 分钟拉取一次新数据；拉取失败时继续展示上一次成功缓存，并标明数据源状态。

## 数据更新

```powershell
..\.tools\python3.exe .\update_data.py
```

在线更新使用：

- 新浪财经：创业板指 399006 日线。
- 蛋卷基金：创业板指周度 PE、PB。
- 中国债券信息网：中国 10 年期国债到期收益率。

PE/PB 和国债收益率可能不是同一自然日。程序按每个估值日匹配此前最近一个国债收益率，并保留每项数据的实际截止日期。

## 手机随时访问

仅在局域网运行只能在家里的 Wi-Fi 下使用。若要在移动网络下随时访问，需要部署到 HTTPS 静态托管服务，例如 GitHub Pages、Cloudflare Pages 或 Vercel。

仓库根目录包含 `.github/workflows/update-market-data.yml`：保留其中的定时任务，让 GitHub Actions 在工作日定时更新数据并重新部署 `mobile_app/`。手机端每次打开会向 `data/app-data.json` 请求最新版本，Service Worker 会在断网时回退到最近一次缓存。

## 数据口径

- 股债利差：`100 / PE - 中国 10 年期国债收益率`。
- Disparity Index 120：`(指数 / MA120 - 1) × 100`。
- 吸引力得分：`0.4 × z_spread - 0.3 × z_pb - 0.3 × z_DI120`。
- 历史均值只使用当前日期以前的数据。
- 三年滚动标准差只使用此前三年，并至少要求 150 个周度观测。
- 历史百分位逐期扩展计算，前 52 个评分只用于冷启动。

历史区间较短，不构成投资建议。
