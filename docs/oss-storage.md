# 阿里云 OSS 私有素材存储

本方案保留现有 Cloudflare Pages、Worker、D1 账号和生成链路，只把对象存储从 R2 切换为阿里云 OSS。浏览器仍只访问 `aglaia.design` 同源接口，OSS AccessKey 永不进入前端。

## 1. 创建 Bucket

1. 在阿里云 OSS 控制台创建 **标准存储** Bucket，建议选择与现有阿里云服务器相同的地域。
2. 读写权限设为 **私有**，开启 **阻止公共访问**。
3. 不开启静态网站托管，不添加公共读 Bucket Policy。
4. Worker 使用公网 Endpoint，例如：
   - 中国香港：`oss-cn-hongkong.aliyuncs.com`
   - 新加坡：`oss-ap-southeast-1.aliyuncs.com`
5. 不要把 `https://`、Bucket 名称或末尾斜杠写入 `OSS_ENDPOINT`。

代码只允许标准的 `oss-*.aliyuncs.com` HTTPS Endpoint，避免把签名凭证发送到任意主机。每次上传同时设置对象私有 ACL 与 AES256 服务端加密。

## 2. 创建专用 RAM 身份

创建仅供 Aglaia 使用的 RAM 用户或角色，不使用主账号 AccessKey，不授予控制台和全量 OSS 权限。将下面策略中的 Bucket 名称替换为真实名称：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "oss:PutObject",
        "oss:GetObject",
        "oss:DeleteObject"
      ],
      "Resource": [
        "acs:oss:*:*:YOUR_BUCKET/studio/*",
        "acs:oss:*:*:YOUR_BUCKET/avatars/*",
        "acs:oss:*:*:YOUR_BUCKET/works/*"
      ]
    }
  ]
}
```

这里不需要 `ListObjects`，也不授予其他 Bucket 或其他云产品权限。

## 3. 配置 Cloudflare Pages 环境变量

在 Cloudflare Pages 项目 `aglaia` 的 **Settings → Variables and Secrets** 中，为 **Production** 配置：

| 名称 | 类型 | 内容 |
| --- | --- | --- |
| `OSS_ACCESS_KEY_ID` | Secret | 专用 RAM 身份的 AccessKey ID |
| `OSS_ACCESS_KEY_SECRET` | Secret | 专用 RAM 身份的 AccessKey Secret |
| `OSS_BUCKET` | Plain text | 私有 Bucket 名称 |
| `OSS_ENDPOINT` | Plain text | 公网 OSS Endpoint |
| `ASSET_URL_SECRET` | Secret | 独立、随机的图片签名密钥 |

`ASSET_URL_SECRET` 可本地生成，例如 `openssl rand -base64 32`。不要把生成结果写进仓库、前端或聊天。已有 `LLM_CONFIG_ENCRYPTION_KEY` 可以作为兼容回退，但独立签名密钥更便于轮换。

如果同时存在 `env.IMAGES` R2 绑定，代码优先使用 R2。本站点当前没有 R2 绑定，配置上述变量后会自动使用 OSS。

**不要在有线上素材时直接来回切换 R2 与 OSS**：对象不会自动迁移，旧记录仍保存原对象键。需要切换已有数据时应先迁移对象。当前 R2 未启用，因此没有这部分历史数据负担。

## 4. 重新部署并验收

环境变量保存后必须重新部署：

```bash
npm run build
npm run test:worker
npm run test:production
npx --yes wrangler@4.175.0 pages deploy dist \
  --project-name aglaia --branch main --commit-dirty=true
```

然后使用真实账号完成以下验收，不能只依赖接口测试替身：

1. `/api/studio/status` 返回 `storage_available: true`、`storage_provider: "oss"`。
2. 上传一张 PNG，确认 OSS Bucket 出现 `studio/<user>/<asset>/original.png`。
3. 确认对象与 Bucket 均为私有，匿名访问 OSS 原地址被拒绝。
4. 工作台图片预览和生成记录中的签名图片可正常显示。
5. 上传 DOCX 和 PDF，检查提取正文、页数与生成请求中的实际内容。
6. 删除未关联素材，确认 OSS 原件与提取正文对象被清理。
7. 删除生成记录，确认未被其他记录引用的素材被清理。
8. 在阿里云操作审计中确认只有预期 RAM 身份和对象前缀被访问。

## 5. 当前边界

- 图片字节默认不发送给文本模型；图片作为生成网页素材通过 `asset://` 引用。
- 自动正文解析上限为 20 MB；大文件可以保留原件但不一定提取正文。
- DOC／PPT／XLS、Pages／Keynote／Numbers 仍需外部转换服务才能完整解析。
- 文档 OSS 单文件上限 100 MB，图片 25 MB；Cloudflare 套餐自身的请求体限制仍然适用。
- 自动化测试可以验证签名请求和完整业务流程，但不能替代真实 OSS 权限、网络和对象清理验收。
