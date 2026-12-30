'use strict';

(function() {
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  }

  function formatDate(value) {
    if (!value) return '-';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? escapeHtml(value) : escapeHtml(date.toLocaleString('zh-CN', { hour12: false }));
  }

  function formatNumber(value) {
    return value === null || value === undefined || value === '' ? '-' : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }

  async function fetchJson(url, options, timeoutMs = 20000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      let data;
      try { data = await response.json(); } catch (error) { throw new Error(`服务返回了无法解析的响应（HTTP ${response.status}）`); }
      return { response, data };
    } finally {
      clearTimeout(timeout);
    }
  }

  function loginRedirectUrl() {
    const target = `${location.pathname || ''}${location.search || ''}`;
    if (!target || target === '/login' || target === '/login.html') return '/login.html';
    return `/login.html?next=${encodeURIComponent(target)}`;
  }

  async function requireAuth() {
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        response = await fetch('/api/auth/me', { cache: 'no-store' });
        break;
      } catch (error) {
        if (attempt === 1) {
          const message = document.getElementById('pageMessage');
          if (message) {
            message.className = 'alert alert-danger';
            message.textContent = '无法连接服务以验证登录状态，请点击刷新重试。';
            message.classList.remove('d-none');
          }
          return null;
        }
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    }
    if (!response.ok) { location.href = loginRedirectUrl(); return null; }
    const data = await response.json();
    const userName = document.getElementById('userName');
    if (userName) userName.textContent = data.user.displayName || data.user.username;
    return data.user;
  }

  const BROWSER_NOTIFY_KEY = 'chinadep.browserNotifications';
  const BROWSER_SEEN_KEY = 'chinadep.browserNotificationSeen';
  const BROWSER_ALERT_INTERVAL_MS = 15000;
  let browserAlertTimer = null;

  function storageGet(key, fallback = null) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (error) { /* storage may be unavailable */ }
  }

  function readSeenKeys() {
    try {
      const keys = JSON.parse(storageGet(BROWSER_SEEN_KEY, '[]'));
      return Array.isArray(keys) ? keys.slice(-300) : [];
    } catch (error) {
      return [];
    }
  }

  function rememberSeen(key) {
    const keys = readSeenKeys();
    if (keys.includes(key)) return false;
    keys.push(key);
    storageSet(BROWSER_SEEN_KEY, JSON.stringify(keys.slice(-300)));
    return true;
  }

  function browserNotifyEnabled() {
    return storageGet(BROWSER_NOTIFY_KEY, 'false') === 'true';
  }

  function browserNotifySupported() {
    return typeof window.Notification !== 'undefined' || Boolean(navigator.serviceWorker);
  }

  function updateBrowserNotifyButton() {
    const button = document.getElementById('browserNotifications');
    if (!button) return;
    const enabled = browserNotifyEnabled() && browserNotifySupported()
      && (!window.Notification || Notification.permission === 'granted');
    button.classList.toggle('active', enabled);
    button.setAttribute('aria-pressed', String(enabled));
    button.title = enabled ? '关闭浏览器提醒' : '启用浏览器提醒';
    const icon = button.querySelector('i');
    if (icon) icon.className = `bi ${enabled ? 'bi-bell-fill' : 'bi-bell'}`;
    const label = button.querySelector('span');
    if (label) label.textContent = enabled ? '提醒已开' : '浏览器提醒';
  }

  function ensureNotificationWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/notification-worker.js').catch(() => {
      /* The constructor fallback still works on desktop browsers. */
    });
  }

  async function showBrowserSystemNotification(title, body, url, key) {
    if (!browserNotifyEnabled() || typeof window.Notification === 'undefined'
      || Notification.permission !== 'granted') return;
    const options = {
      body,
      tag: key,
      renotify: true,
      data: { url },
    };
    try {
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.ready;
        if (registration && typeof registration.showNotification === 'function') {
          await registration.showNotification(title, options);
          return;
        }
      }
      const notification = new Notification(title, options);
      notification.onclick = () => {
        window.focus();
        location.href = url;
        notification.close();
      };
    } catch (error) {
      /* The in-page toast below remains available if the system API rejects. */
    }
  }

  function toastContainer() {
    let container = document.getElementById('browserAlertToasts');
    if (container) return container;
    container = document.createElement('div');
    container.id = 'browserAlertToasts';
    container.className = 'browser-alert-toasts';
    document.body.appendChild(container);
    return container;
  }

  function showBrowserToast({ title, body, url }) {
    const container = toastContainer();
    const toast = document.createElement('a');
    toast.className = 'browser-alert-toast';
    toast.href = url;
    toast.innerHTML = `<div class="browser-alert-toast-icon"><i class="bi bi-bell-fill"></i></div><div><div class="browser-alert-toast-title"></div><div class="browser-alert-toast-body"></div></div><button type="button" class="btn-close ms-2" aria-label="关闭"></button>`;
    toast.querySelector('.browser-alert-toast-title').textContent = title;
    toast.querySelector('.browser-alert-toast-body').textContent = body;
    toast.querySelector('button').addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      toast.remove();
    });
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 30000);
  }

  function monitorOrderUrl(alert) {
    const monitorId = alert.monitorId ?? alert.id;
    const params = new URLSearchParams({
      monitorId: String(monitorId),
      assetId: String(alert.assetId),
      priceMode: alert.orderPriceMode || alert.priceMode,
      thresholdPrice: String(alert.orderThresholdPrice ?? alert.thresholdPrice),
    });
    if (alert.targetGoodsName) params.set('targetGoodsName', alert.targetGoodsName);
    return `/order-confirm.html?${params.toString()}`;
  }

  async function pollBrowserAlerts() {
    if (!browserNotifyEnabled()) return;
    try {
      const [monitorResponse, connectionResponse] = await Promise.all([
        fetch('/api/monitors/status'),
        fetch('/api/connections'),
      ]);
      if (monitorResponse.ok) {
        const data = await monitorResponse.json();
        for (const alert of data.alerts || []) {
          const key = `price:${alert.monitorId}:${alert.lastAlertAt || alert.currentPrice}`;
          if (!rememberSeen(key)) continue;
          const variant = alert.targetGoodsName || '<任意>';
          const current = Number(alert.currentPrice).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
          const threshold = Number(alert.thresholdPrice).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
          const body = `${alert.assetName} / ${variant}\n当前 ¥${current}，提醒线 ¥${threshold}`;
          const url = monitorOrderUrl(alert);
          showBrowserToast({ title: '价格提醒', body, url });
          showBrowserSystemNotification('Chinadep Watch 价格提醒', body, url, key);
        }
      }
      if (connectionResponse.ok) {
        const data = await connectionResponse.json();
        for (const connection of data.connections || []) {
          if (connection.status !== 'expired') continue;
          const key = `connection:${connection.id}:${connection.updatedAt || connection.lastVerifiedAt}`;
          if (!rememberSeen(key)) continue;
          const body = `平台账号 ${connection.mobile} 登录已失效，请重新登录。`;
          const url = `/accounts.html?connectionId=${connection.id}`;
          showBrowserToast({ title: '登录失效提醒', body, url });
          showBrowserSystemNotification('Chinadep Watch 登录失效', body, url, key);
        }
      }
    } catch (error) {
      /* A transient polling failure should not interrupt the page. */
    }
  }

  function startBrowserAlerts() {
    ensureNotificationWorker();
    updateBrowserNotifyButton();
    if (browserAlertTimer) clearInterval(browserAlertTimer);
    browserAlertTimer = setInterval(pollBrowserAlerts, BROWSER_ALERT_INTERVAL_MS);
    pollBrowserAlerts();
  }

  async function toggleBrowserNotifications() {
    if (!browserNotifySupported()) throw new Error('当前浏览器不支持系统通知');
    if (browserNotifyEnabled()) {
      storageSet(BROWSER_NOTIFY_KEY, 'false');
      updateBrowserNotifyButton();
      return false;
    }
    if (typeof window.Notification === 'undefined') throw new Error('当前浏览器不支持系统通知');
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('浏览器通知权限未开启');
    storageSet(BROWSER_NOTIFY_KEY, 'true');
    ensureNotificationWorker();
    updateBrowserNotifyButton();
    await pollBrowserAlerts();
    return true;
  }

  function browserNotificationState() {
    const supported = browserNotifySupported();
    const permission = typeof window.Notification === 'undefined' ? 'unsupported' : Notification.permission;
    return {
      supported,
      permission,
      enabled: supported && browserNotifyEnabled() && permission === 'granted',
    };
  }

  async function sendBrowserTestNotification() {
    if (!browserNotifySupported()) throw new Error('当前浏览器不支持系统通知');
    if (!browserNotifyEnabled() || typeof window.Notification === 'undefined'
      || Notification.permission !== 'granted') {
      const enabled = await toggleBrowserNotifications();
      if (!enabled) await toggleBrowserNotifications();
    }
    if (!browserNotifyEnabled() || Notification.permission !== 'granted') {
      throw new Error('浏览器通知未启用或未获得权限');
    }
    const title = 'Chinadep Watch 测试通知';
    const body = '浏览器提醒工作正常。价格提醒和账号失效会在这里显示。';
    const key = `test:${Date.now()}`;
    showBrowserToast({ title, body, url: '/monitoring.html' });
    await showBrowserSystemNotification(title, body, '/monitoring.html', key);
    return { ok: true };
  }

  function bindBrowserNotifications() {
    const button = document.getElementById('browserNotifications');
    if (!button) return;
    updateBrowserNotifyButton();
    button.addEventListener('click', async () => {
      try {
        await toggleBrowserNotifications();
      } catch (error) {
        showBrowserToast({
          title: '浏览器提醒',
          body: error.message || '无法启用浏览器提醒',
          url: '#',
        });
      }
    });
    if (browserNotifyEnabled() && typeof window.Notification !== 'undefined'
      && Notification.permission === 'granted') startBrowserAlerts();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && browserNotifyEnabled()) pollBrowserAlerts();
    });
  }

  const shellItems = [
    { page: 'accounts', href: '/accounts.html', icon: 'bi-box-arrow-in-right', label: '平台登录' },
    { page: 'products', href: '/products.html', icon: 'bi-box-seam', label: '商品列表' },
    { page: 'holdings', href: '/holdings.html', icon: 'bi-wallet2', label: '我的资产' },
    { page: 'monitoring', href: '/monitoring.html', icon: 'bi-bell', label: '价格监控' },
    { page: 'order-rules', href: '/order-rules.html', icon: 'bi-cart-check', label: '下单规则' },
    { page: 'settings', href: '/settings.html', icon: 'bi-gear', label: '系统设置' },
  ];

  function renderShellHeader() {
    const header = document.querySelector('.app-header');
    if (!header) return;
    const currentUserName = header.querySelector('#userName')?.textContent || '-';
    header.className = 'app-header navbar navbar-expand bg-body';
    header.innerHTML = '<div class="container-fluid"><ul class="navbar-nav"><li class="nav-item d-lg-none"><button class="nav-link sidebar-toggle-button" type="button" aria-label="打开导航菜单" aria-expanded="false"><i class="bi bi-list fs-4"></i></button></li></ul><a href="/accounts.html" class="navbar-brand brand-mark"><b>Chinadep</b> Watch</a><ul class="navbar-nav ms-auto align-items-center"><li class="nav-item"><button id="browserNotifications" class="btn btn-link nav-link browser-notify-button" type="button" aria-pressed="false" title="启用浏览器提醒"><i class="bi bi-bell"></i><span>浏览器提醒</span></button></li><li class="nav-item me-2 text-muted small"><i class="bi bi-person-circle me-1"></i><span id="userName">-</span></li><li class="nav-item"><button id="logout" class="btn btn-link nav-link" type="button">退出登录</button></li></ul></div>';
    header.querySelector('#userName').textContent = currentUserName;
  }

  function setSidebarOpen(open) {
    document.body.classList.toggle('sidebar-open', open);
    const button = document.querySelector('.sidebar-toggle-button');
    if (button) button.setAttribute('aria-expanded', String(open));
  }

  function bindSidebarToggle() {
    const button = document.querySelector('.sidebar-toggle-button');
    if (button) button.addEventListener('click', event => {
      event.stopPropagation();
      setSidebarOpen(!document.body.classList.contains('sidebar-open'));
    });
    const sidebar = document.querySelector('.app-sidebar');
    if (sidebar) sidebar.addEventListener('click', event => {
      if (event.target.closest('a.nav-link') && window.innerWidth < 992) setSidebarOpen(false);
    });
    document.addEventListener('click', event => {
      if (window.innerWidth >= 992 || !document.body.classList.contains('sidebar-open')) return;
      if (event.target.closest('.app-sidebar') || event.target.closest('.sidebar-toggle-button')) return;
      setSidebarOpen(false);
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth >= 992) setSidebarOpen(false);
    });
  }

  function renderShellSidebar() {
    const sidebar = document.querySelector('.app-sidebar');
    if (!sidebar) return;
    sidebar.className = 'app-sidebar bg-dark shadow';
    sidebar.setAttribute('data-bs-theme', 'dark');
    sidebar.innerHTML = '<div class="sidebar-brand"><a href="/accounts.html" class="brand-link"><i class="bi bi-grid-1x2-fill me-2"></i><span class="brand-text fw-light">资产监控平台</span></a></div><div class="sidebar-wrapper"><nav><ul class="nav sidebar-menu flex-column">' + shellItems.map(item => '<li class="nav-item"><a href="' + item.href + '" class="nav-link" data-page="' + item.page + '"><i class="nav-icon bi ' + item.icon + '"></i><p>' + item.label + '</p></a></li>').join('') + '</ul></nav></div>';
  }

  function normalizeShell(activePage) {
    document.body.classList.add('layout-fixed', 'sidebar-expand-lg', 'bg-body-tertiary');
    renderShellHeader();
    renderShellSidebar();
    document.querySelectorAll('[data-page]').forEach(link => link.classList.toggle('active', link.dataset.page === activePage));
  }

  function initShell(activePage) {
    normalizeShell(activePage);
    bindSidebarToggle();
    bindBrowserNotifications();
    const logout = document.getElementById('logout');
    if (logout) logout.addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/login'; });
  }

  window.ConsoleApp = {
    escapeHtml,
    formatDate,
    formatNumber,
    fetchJson,
    requireAuth,
    initShell,
    browserNotificationState,
    toggleBrowserNotifications,
    sendBrowserTestNotification,
  };
})();
