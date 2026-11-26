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

  async function requireAuth() {
    const response = await fetch('/api/auth/me');
    if (!response.ok) { location.href = '/login'; return null; }
    const data = await response.json();
    const userName = document.getElementById('userName');
    if (userName) userName.textContent = data.user.displayName || data.user.username;
    return data.user;
  }

  const shellItems = [
    { page: 'accounts', href: '/accounts.html', icon: 'bi-box-arrow-in-right', label: '平台登录' },
    { page: 'products', href: '/products.html', icon: 'bi-box-seam', label: '商品列表' },
    { page: 'monitoring', href: '/monitoring.html', icon: 'bi-bell', label: '价格监控' },
    { page: 'settings', href: '/settings.html', icon: 'bi-gear', label: '系统设置' },
  ];

  function renderShellHeader() {
    const header = document.querySelector('.app-header');
    if (!header) return;
    const currentUserName = header.querySelector('#userName')?.textContent || '-';
    header.className = 'app-header navbar navbar-expand bg-body';
    header.innerHTML = '<div class="container-fluid"><a href="/accounts.html" class="navbar-brand brand-mark"><b>Chinadep</b> Watch</a><ul class="navbar-nav ms-auto align-items-center"><li class="nav-item me-2 text-muted small"><i class="bi bi-person-circle me-1"></i><span id="userName">-</span></li><li class="nav-item"><button id="logout" class="btn btn-link nav-link" type="button">退出登录</button></li></ul></div>';
    header.querySelector('#userName').textContent = currentUserName;
  }

  function renderShellSidebar() {
    const sidebar = document.querySelector('.app-sidebar');
    if (!sidebar) return;
    sidebar.className = 'app-sidebar bg-dark shadow';
    sidebar.setAttribute('data-bs-theme', 'dark');
    sidebar.innerHTML = '<div class="sidebar-brand"><a href="/accounts.html" class="brand-link"><span class="brand-text fw-light">资产监控平台</span></a></div><div class="sidebar-wrapper"><nav><ul class="nav sidebar-menu flex-column">' + shellItems.map(item => '<li class="nav-item"><a href="' + item.href + '" class="nav-link" data-page="' + item.page + '"><i class="nav-icon bi ' + item.icon + '"></i><p>' + item.label + '</p></a></li>').join('') + '</ul></nav></div>';
  }

  function normalizeShell(activePage) {
    document.body.classList.add('layout-fixed', 'sidebar-expand-lg', 'bg-body-tertiary');
    renderShellHeader();
    renderShellSidebar();
    document.querySelectorAll('[data-page]').forEach(link => link.classList.toggle('active', link.dataset.page === activePage));
  }

  function initShell(activePage) {
    normalizeShell(activePage);
    const logout = document.getElementById('logout');
    if (logout) logout.addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/login'; });
  }

  window.ConsoleApp = { escapeHtml, formatDate, formatNumber, fetchJson, requireAuth, initShell };
})();
