'use strict';

const assert = require('assert');
const { app } = require('egg-mock/bootstrap');

describe('mobile console shell', () => {
  it('renders a mobile sidebar toggle and manages open state', async () => {
    const script = await app.httpRequest().get('/console.js').expect(200);
    const styles = await app.httpRequest().get('/console.css').expect(200);
    assert(script.text.includes('sidebar-toggle-button'));
    assert(script.text.includes("classList.toggle('sidebar-open'"));
    assert(script.text.includes("event.target.closest('a.nav-link')"));
    assert(styles.text.includes('body.sidebar-open .app-sidebar'));
    assert(styles.text.includes('body.sidebar-open::after'));
    assert(styles.text.includes('inset: 3.5rem auto 0 0'));
    assert(styles.text.includes('width: calc(100vw - 3rem)'));
    assert(styles.text.includes('text-overflow: ellipsis'));
    assert(styles.text.includes('flex-direction: column !important'));
    assert(styles.text.includes('align-items: stretch !important'));
    assert(styles.text.includes('grid-template-columns: none !important'));
    assert(styles.text.includes('width: 100% !important'));
  });

  it('offers deduplicated system and in-page browser alerts', async () => {
    const script = await app.httpRequest().get('/console.js').expect(200);
    const worker = await app.httpRequest().get('/notification-worker.js').expect(200);
    const styles = await app.httpRequest().get('/console.css').expect(200);
    assert(script.text.includes("BROWSER_NOTIFY_KEY = 'chinadep.browserNotifications'"));
    assert(script.text.includes('Notification.requestPermission()'));
    assert(script.text.includes("navigator.serviceWorker.register('/notification-worker.js')"));
    assert(script.text.includes('registration.showNotification'));
    assert(script.text.includes('function rememberSeen(key)'));
    assert(script.text.includes('function showBrowserToast'));
    assert(script.text.includes("fetch('/api/monitors/status')"));
    assert(script.text.includes("fetch('/api/connections')"));
    assert(worker.text.includes("addEventListener('notificationclick'"));
    assert(worker.text.includes('clients.openWindow'));
    assert(styles.text.includes('.browser-alert-toast'));
  });

  it('offers a dedicated browser notification test from settings', async () => {
    const script = await app.httpRequest().get('/console.js').expect(200);
    const settings = await app.httpRequest().get('/settings.html').expect(200);
    assert(script.text.includes('async function sendBrowserTestNotification()'));
    assert(script.text.includes('sendBrowserTestNotification'));
    assert(settings.text.includes('id="testBrowserNotification"'));
    assert(settings.text.includes('通知设置'));
    assert(settings.text.includes('发送飞书测试通知'));
    assert(settings.text.includes('发送浏览器测试通知'));
    assert.equal(settings.text.includes('>飞书通道</h3>'), false);
    assert.equal(settings.text.includes('>浏览器提醒</h3>'), false);
    assert(settings.text.includes('function renderBrowserNotificationState()'));
    assert(settings.text.includes('sendBrowserTestNotification()'));
    assert(settings.text.includes('class="settings-stack"'));
    assert.equal((settings.text.match(/<section class="card">/g) || []).length, 2);
    assert(settings.text.includes('class="settings-channel h-100"'));
    assert.equal(settings.text.includes('col-xl-7'), false);
  });

  it('serves local vendor assets without blocking on external jsdelivr CDN and preserves login next URL', async () => {
    const pages = [ '/order-confirm.html', '/monitoring.html', '/login.html', '/products.html' ];
    for (const pagePath of pages) {
      const page = await app.httpRequest().get(pagePath).expect(200);
      assert.equal(page.text.includes('cdn.jsdelivr.net'), false, `${pagePath} should not block on cdn.jsdelivr.net`);
    }
    await app.httpRequest().get('/vendor/bootstrap@5.3.3/dist/css/bootstrap.min.css').expect(200);
    await app.httpRequest().get('/vendor/admin-lte@4.0.0-beta3/dist/css/adminlte.min.css').expect(200);
    await app.httpRequest().get('/vendor/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css').expect(200);
    await app.httpRequest().get('/vendor/tabulator-tables@6.4.0/dist/js/tabulator.min.js').expect(200);

    const confirm = await app.httpRequest().get('/order-confirm.html').expect(200);
    assert(confirm.text.includes('id="neCaptchaScript"'));
    assert(confirm.text.includes('async'));

    const login = await app.httpRequest().get('/login.html').expect(200);
    assert(login.text.includes('function safeNextUrl()'));
    const redirect = await app.httpRequest().get('/login?next=%2Forder-confirm.html%3FmonitorId%3D1').expect(302);
    assert.equal(redirect.headers.location, '/login.html?next=%2Forder-confirm.html%3FmonitorId%3D1');
  });
});
