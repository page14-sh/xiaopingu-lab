Page({
  data: {
    expertOpen: false,
    loginError: '',
    evidenceOpen: false
  },

  onShow() {
    this.login();
  },
  async login() {
    this.setData({ loginError: '' });
    try { await getApp().ensureVisitor(); }
    catch { this.setData({ loginError: '微信登录暂未完成，请重试。' }); }
  },
  togglePanel(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ [key]: !this.data[key] });
  },

  startAssessment() {
    wx.navigateTo({ url: '/pages/assessment/index' });
  },

  openRecords() {
    wx.navigateTo({ url: '/pages/my/index' });
  }
});
