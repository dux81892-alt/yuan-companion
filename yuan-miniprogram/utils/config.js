// WorkBuddy 云服务公开配置（仅含可下发到客户端的公开字段）
// endpoint 与 publishableKey 均来自 publicConfig，禁止硬编码其它域名或改成任何推测值。
const publicConfig = {
  endpoint: 'https://mp-api.app.workbuddy.host',
  publishableKey: 'REPLACE_WITH_YOUR_WORKBUDDY_PUBLISHABLE_KEY',
}

module.exports = { publicConfig }
