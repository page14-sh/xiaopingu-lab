# 服务号网页版「我的评估」

菜单类型选「跳转网页」，菜单名填「我的评估」，完整网址为 `https://www.xpgpsy.com/my-assessment.html`。网站入口 `wechat.html` 展示 `wx-qr.jpg` 服务号二维码。建议关注回复为「欢迎关注小平菇！点底部菜单『我的评估』，用当前微信身份开始或查看评估。」

## 上线配置

1. 确认 CloudBase 自定义域名 `www.xpgpsy.com` 已关联覆盖该域名的有效证书，根路径指向静态网站托管。在微信服务号后台确认账号具备网页授权权限，配置网页授权域名 `www.xpgpsy.com`。将微信提供的 `MP_verify_*.txt` 原文件放在该域名根目录，确认可以原样读取，再点校验。
2. 在项目环境 `xpg-demo-d3gzsswtcc3233ea0` 打开「集成中心 → 微信公众号」。在控制台录入服务号 AppID、AppSecret。打开实际生成的 HTTP 函数，核对它提供 `POST /oauth/config` 和 `POST /oauth/token`。前者返回集成配置的 AppID，后者以 `{code}` 换取身份。函数访问权限限制到可信服务端调用。
3. 在 CloudRun 服务 `xiaopingu-assessment` 的现有环境变量中新增 `XPG_OFFICIAL_OAUTH_FUNCTION`，值为上一步实际生成的函数名。保留既有 `TCB_ENV`、`CLOUDBASE_APIKEY`、`XPG_SESSION_SECRET` 及其余服务配置。后端使用环境 API Key 调用本环境的函数，静态页面只接收平台自己的短期来访者会话。此功能使用已有私有的 visitors / identity_assertions 集合，无需迁移历史评估。
4. 部署新版 API 和 `legacy-web/` 中的静态站点。预览服务号菜单，用两部手机或两个微信账号测试首次登录、填写初评、再次打开菜单、报告列表与详情；核实甲的记录只在甲的账号出现后再发布菜单。

## 记录与身份

网页在微信内以 `snsapi_base` 授权，用服务号 AppID 和经服务端验证的 openid 定位来访者，重复进入能找到原记录。首次进入若没有记录，可直接开始新评估。服务号、小程序和历史填写凭证各自保有原始身份，旧记录可凭原链接查看。普通浏览器保留既有评估号入口。

参考 [CloudBase 公众号集成接入指南](https://docs.cloudbase.net/integration/wechat-official-oauth)。
