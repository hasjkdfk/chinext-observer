# 手机端云端部署

1. 在手机浏览器登录 GitHub。
2. 打开 `https://github.com/new/import`。
3. 在 Source repository 中选择 URL，粘贴仓库来源地址并导入。
4. 导入后打开仓库的 Settings → Pages。
5. 在 Build and deployment 中把 Source 设为 GitHub Actions。
6. 打开 Actions → Update ChiNext mobile data → Run workflow。
7. 工作流成功后，网站地址为 `https://你的用户名.github.io/仓库名/`。

以后 GitHub Actions 会在工作日定时更新数据并重新发布页面。电脑不需要开机，手机只需保留这个固定网址。
