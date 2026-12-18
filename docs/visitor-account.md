# 来访者网页登录

网页保留介绍页。访客可在页首点「登录」或「注册」，也可点「开始匹配评估」再登录。注册自动登录，若从开始按钮进入则继续安全筛查和知情同意。咨询师、管理员、服务号、小程序及演示身份独立。

- 用户名支持 3–32 位汉字、英文字母、数字、下划线和短横线，首位为汉字、字母或数字。全角转半角，英文忽略大小写。密码为 12–128 个字符，无需邀请码。不采集手机号、邮箱，也没有自助找回密码功能。
- 「我的评估」按登录身份列出本人提交的评估。旧报告仍可按原凭证查阅，不会自动绑定到新账号。查看新账号报告、预约和咨询档案需要有效登录。换设备需重新登录。
- 当前登录保存在浏览器标签页中，最长 8 小时。每个账号最多保留最近 5 个有效会话。退出当前会话时服务端撤销该会话，并清除本账号在该设备的草稿和评估缓存。

## 运维

账号接口使用现有 CloudRun 来访者会话，分别在正式与预览数据前缀下使用 `visitor_accounts` 和 `visitors` 两个仅服务端可访问的集合。用户名规范化后生成账号文档键，密码只存带独立随机盐的 scrypt 验证值。账号记录与独立来访者身份在同一事务内创建。客户端不能直接写入这两个集合。

- 注册及登录分别调用 `POST /auth/visitor-account/register` 和 `POST /auth/visitor-account/login`，参数为 username、password。
- 会话检查使用 `GET /auth/visitor-account/session`，退出使用 `POST /auth/visitor-account/logout`。
- 本人报告列表使用 `GET /v1/xg/portal/my-assessments`。新建评估要求来访者会话，不能用报告号替代登录。

可运行 `npm run test:cloudbase` 和 `node scripts/verify-visitor-account-browser.cjs` 做回归。浏览器测试依赖 Playwright，可设置 `XPG_CHROMIUM_PATH`，只使用本地模拟数据。
