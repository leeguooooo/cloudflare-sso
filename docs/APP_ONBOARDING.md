# 接入新 App（不改代码、不重新部署）

每个 App 写一份清单 `apps/<key>.json`，用 `scripts/register-app.mjs` 写进 D1（misonote）。脚本只插入缺的行，不改、不删已有的行，跑几遍结果都一样。

## 清单格式

```json
{
  "tenant_id": "tenant-image",
  "tenant_name": "Image Host",
  "clients": [
    {
      "client_id": "leeguoo-image-web",
      "name": "Image Host Web",
      "redirect_uris": ["https://image.leeguoo.com/auth/callback", "http://localhost:8799/auth/callback"]
    },
    {
      "client_id": "leeguoo-image-extension",
      "name": "Image Host Extension",
      "redirect_uris": [],
      "grant_types": "refresh_token urn:ietf:params:oauth:grant-type:device_code"
    }
  ],
  "roles": [
    { "name": "admin", "description": "Image host admin", "permissions": ["upload:images", "manage:images"] },
    { "name": "uploader", "description": "Can upload images", "permissions": ["upload:images"] }
  ],
  "admins": ["someone@example.com"]
}
```

- `clients`：只支持 public client（没有 secret）。`grant_types` 不写就是 `authorization_code pkce refresh_token`；用授权码就必须带 `pkce` 和至少一个 `redirect_uri`。设备码登录（RFC 8628，电视、CLI、浏览器扩展）写 `refresh_token urn:ietf:params:oauth:grant-type:device_code`，不填回调地址。`http://` 只允许 localhost / 127.0.0.1。
- `roles`：权限写成 `action:resource`。每个角色都挂到清单里的每个 client 上（`client_roles`），和 `POST /api/admin/apps/bootstrap` 的做法一样。清单里没写的角色不会建。
- `admins`：给这些邮箱授 `admin` 角色，前提是这个人已经登录过这个 App（租户下已经有 user）。没登录过的跳过，不会替他建账号。

新用户第一次登录时，系统会自动建一个没有权限的 `user` 角色并授给他，所以 token 里 `roles` 是 `["user"]`、`perms` 是空的。App 按 `perms` 判断能做什么。

## 用法

```bash
pnpm wrangler:config:prod                                      # wrangler.toml 指向生产库
node scripts/register-app.mjs apps/image.json                  # 只打印 SQL 和清单摘要，不连库
node scripts/register-app.mjs apps/image.json --remote         # 再和线上库对比（只读），列出哪些行是新的
node scripts/register-app.mjs apps/image.json --remote --apply # 写入
```

对比结果里 `+` 是要新增的行，`=` 是已经有的。已有的 client 和清单不一致（名字、回调地址、grant_types）时会标出来，但不会改，要改去后台 `/admin/apps`。清单里的 client_id 已经属于别的租户时，脚本报错退出，什么都不写。

给已有用户授角色：

```bash
node scripts/register-app.mjs apps/image.json --remote --grant someone@example.com admin          # 查状态
node scripts/register-app.mjs apps/image.json --remote --grant someone@example.com admin --apply  # 写入
```

按 `global_accounts.normalized_email` 找账号，再找这个账号在该租户下的 user。没有账号、还没登录过这个 App、角色不存在，都会直接说明并以非零退出。授权后要等对方刷新 token 或重新登录才生效。

其他参数：

- `--local [--persist-to <dir>]`：对本地 D1 跑，测试用
- `--db <name>`：默认 `misonote`
- `--out <file>`：把 SQL 另存一份
- `WRANGLER=wrangler-accounts`：换掉默认的 `npx wrangler`

`--apply` 必须带 `--remote` 或 `--local`，没有默认值。

## 后台接口

平台管理员也可以把同一份清单直接发给 `POST /api/admin/apps/bootstrap`：

```json
{ "manifest": { "tenant_id": "tenant-image", "...": "..." } }
```

接口和脚本用的是同一份 SQL（`server/lib/app-manifest.mjs`）。有 `admin` 角色时，调用的管理员会成为这个 App 的 admin，和内置的 `app_key` 一样。
