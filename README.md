# 账本移动端

React + TypeScript 的 PWA/Capacitor 客户端。Android Debug APK 由 GitHub Actions 构建为 workflow artifact。

## 构建

需要 Node.js 24 和 pnpm 11.25：

```sh
pnpm install --frozen-lockfile
pnpm build
```

Android 构建请在 GitHub Actions 的 `Build Android` 工作流运行完成后下载 `personal-finance-android-debug` artifact。该 APK 未签名，仅供自托管测试安装。

## 连接后端

首次打开后，在右上角设置中填写 Arch 主机上的 HTTPS 服务地址，以及后端 `.env` 中配置的 `APP_SECRET`。不要将访问密钥写入源码或提交到仓库。Vite 开发服务器默认把 `/api` 转发到 `http://localhost:8000`。

## 离线行为

客户端缓存最近加载的数据，并将收入、支出和转账操作暂存到 IndexedDB；网络恢复后按顺序带幂等键提交。账户创建与账单导入需要在线完成。
