## tmdb-proxy

一个部署在 Vercel 上的 TMDB API 透传代理。除请求的上游 host 改为
`api.themoviedb.org` 外，保留 TMDB 的路径、查询参数、HTTP 方法、请求头和请求体，
并原样返回上游状态码、响应头和响应体。

### 路由

| 代理路径 | 上游 | 说明 |
| --- | --- | --- |
| `/3/*` | `https://api.themoviedb.org/3/*` | TMDB v3 API |
| `/4/*` | `https://api.themoviedb.org/4/*` | TMDB v4 API |
| `/t/p/*` | `https://image.tmdb.org/t/p/*` | 图片，不需要认证 |
| `/img/t/p/*` | `https://image.tmdb.org/t/p/*` | 兼容 Zora 图片地址的图片别名，不需要认证 |
| `/` | GitHub 仓库 | Vercel 重定向 |

### 认证规则

支持 TMDB 官方的两种调用方凭据：

- 查询参数 `api_key`
- `Authorization` 请求头（例如 `Authorization: Bearer <read-access-token>`）

凭据优先级：

1. **调用方自己传了非空凭据**：原样转发调用方的 `api_key` 或 `Authorization`，
   不需要 `x-zora-token`。无效的调用方凭据由 TMDB 返回 401，不会回退到内置凭据。
   `/4/*` 同样支持调用方的 `api_key` 或 Bearer 凭据。
   空或仅空白的 `api_key` / `Authorization` 不算调用方凭据，会按未传凭据处理并移除。
2. **没有调用方凭据**：请求必须带 `x-zora-token` 请求头，值任意（包括空值），
   仅检查该请求头是否存在。此时：
   - `/3/*` 使用内置 v3 API Key：向查询串追加 `api_key`；
   - `/4/*` 使用内置 v4 Read Access Token：添加 `Authorization: Bearer ...`。
   - `x-zora-token` 不会被转发给 TMDB。
3. **调用方凭据和 `x-zora-token` 都没有**：不请求上游，直接返回 HTTP 400：
   `{"success":false,"status_code":400,"status_message":"参数不对"}`。

内置凭据位于 `api/tmdb.js`，不会出现在代理的响应中。

### 示例

```bash
# 无调用方 key：v3 使用内置 v3 key
curl 'https://<your-domain>/3/configuration' \
  -H 'x-zora-token: any-value'

# 无调用方 key：v4 使用内置 v4 access token
curl 'https://<your-domain>/4/list/1' \
  -H 'x-zora-token: any-value'

# 调用方自己的 v3 key，不需要 x-zora-token
curl 'https://<your-domain>/3/configuration?api_key=<your-v3-key>'

# 调用方自己的 Bearer token，不需要 x-zora-token
curl 'https://<your-domain>/4/list/1' \
  -H 'Authorization: Bearer <your-read-access-token>'
```

### 部署

[![Vercel](https://vercel.com/button)](https://vercel.com/import/project?template=https://github.com/zoramedia/tmdb-proxy)

1. 在 Vercel 导入本仓库，或先绑定自己的域名后导入。
2. 无需配置环境变量，默认上游为 `api.themoviedb.org`。
3. 绑定自己的域名，该域名即为 TMDB 代理域名。

### 测试

```bash
npm test
```

测试只使用 Node.js 内置测试运行器，不需要安装依赖。

## 感谢

本项目派生自 [imaliang/tmdb-proxy](https://github.com/imaliang/tmdb-proxy)。

[本项目 CDN 加速及安全防护由 Tencent EdgeOne 赞助](https://edgeone.ai/zh?from=github)

<a href="https://edgeone.ai/zh?from=github">
  <img src="https://edgeone.ai/media/34fe3a45-492d-4ea4-ae5d-ea1087ca7b4b.png" width="400" alt="Tencent EdgeOne">
</a>
