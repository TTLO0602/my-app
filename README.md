# 卡密系统 Demo

零依赖 Node.js 原生 http 服务器，含卡密生成、激活、HMAC token 验证、SSE 实时状态。

## 本地运行

```bash
npm start
# 或 node server.js
```

- 用户页 http://127.0.0.1:8081
- 管理页 http://127.0.0.1:8081/admin.html

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 8081 | 监听端口，Render 自动注入 |
| `DATA_DIR` | `./data` | 卡密存储目录，挂载磁盘后指向磁盘路径 |
| `SECRET` | 内置默认值 | token 签名密钥，生产必须改 |

## 部署到 Render

1. 推到 GitHub
2. Render → New Web Service → 连仓库
3. Build Command 留空，Start Command `node server.js`
4. 可选：Environment 里设 `SECRET`；要卡密不丢，加一个 Disk 挂到 `/var/data` 并把 `DATA_DIR` 设为 `/var/data`
