const { ensureXgSession, initXgCloud } = require('./utils/xg-api');

App({
  onLaunch() {
    if (wx.cloud) initXgCloud();
  },
  async ensureVisitor() {
    const session = await ensureXgSession();
    return session.visitor;
  }
});
