'use strict';

(function() {
  const PREFETCH_PAGE_SIZE = 100;
  const PREFETCH_INTERVAL_MS = 350;

  function createListState(kind) {
    return { kind, rows: [], rowIds: new Set(), total: null, nextPage: 1, loadedPages: 0, cachedPages: 0, freshPages: 0, fetchedAt: null, done: false, error: null };
  }

  function isEmptyToken(value) {
    return value === null || value === undefined || String(value).trim() === '';
  }

  function compareTokenIds(a, b, aRow, bRow, _column, dir) {
    const aEmpty = isEmptyToken(a);
    const bEmpty = isEmptyToken(b);
    if (aEmpty !== bEmpty) {
      return (aEmpty ? 1 : -1) * (dir === 'desc' ? -1 : 1);
    }
    if (!aEmpty && !bEmpty) {
      const aText = String(a).trim();
      const bText = String(b).trim();
      if (/^\d+$/.test(aText) && /^\d+$/.test(bText)) {
        const aNorm = aText.replace(/^0+/, '') || '0';
        const bNorm = bText.replace(/^0+/, '') || '0';
        if (aNorm.length !== bNorm.length) return aNorm.length - bNorm.length;
        if (aNorm !== bNorm) return aNorm < bNorm ? -1 : 1;
        if (aText !== bText) return aText < bText ? -1 : 1;
      } else {
        const cmp = aText.localeCompare(bText, undefined, { numeric: true, sensitivity: 'base' });
        if (cmp !== 0) return cmp;
      }
    }
    const aData = aRow && typeof aRow.getData === 'function' ? aRow.getData() : null;
    const bData = bRow && typeof bRow.getData === 'function' ? bRow.getData() : null;
    const aName = String((aData && (aData.goodsName || aData.assetsName)) || '');
    const bName = String((bData && (bData.goodsName || bData.assetsName)) || '');
    return aName.localeCompare(bName, 'zh-CN');
  }

  function create(options) {
    const { escapeHtml, formatDate, formatNumber, fetchJson } = options;
    const modalElement = document.getElementById('salesModal');
    if (!modalElement) throw new Error('salesModal is missing');
    const modal = bootstrap.Modal.getOrCreateInstance(modalElement);
    let table = null;
    const state = {
      assetId: null,
      kind: 'listings',
      requestId: 0,
      lists: { listings: createListState('listings'), transactions: createListState('transactions') },
    };

    function activeList() { return state.lists[state.kind]; }
    function formatCount(value) { return value === null || value === undefined ? '-' : formatNumber(value); }
    function formatPrice(value) { return value === null || value === undefined ? '<span class="text-muted">平台未展示</span>' : `￥${formatNumber(value)}`; }

    function statusLabel(row, kind) {
      const tradeStatus = kind === 'transactions'
        ? (row.listedStatus === 5 ? '已成交' : `交易状态 ${row.listedStatus ?? '-'}`)
        : (row.listedStatus === 2 ? '在售' : `挂牌状态 ${row.listedStatus ?? '-'}`);
      const rightsStatus = row.rightsStatus === 1 ? '权益未使用'
        : row.rightsStatus === 10 ? '权益部分使用'
          : row.rightsStatus === 2 ? '权益已使用' : null;
      return rightsStatus ? `${tradeStatus} · ${rightsStatus}` : tradeStatus;
    }

    function listingTime(row) {
      const listed = row.listedTime ? formatDate(row.listedTime) : '<span class="text-muted">挂牌时间未提供</span>';
      const validity = row.removeDays === null || row.removeDays === undefined ? '当前在售' : `有效期 ${formatNumber(row.removeDays)} 天`;
      return `${listed}<br><span class="text-muted small">${validity}</span>`;
    }

    function transactionTime(row) {
      return `${formatDate(row.listedTime)}<br><span class="text-muted small">更新 ${formatDate(row.modifyTime)}</span>`;
    }

    function dateSortValue(value) {
      if (!value) return 0;
      const parsed = Date.parse(String(value).replace(' ', 'T'));
      return Number.isFinite(parsed) ? parsed : 0;
    }

    function toTableRows(rows, kind) {
      return rows.map(row => ({
        ...row,
        displayPrice: row.listedPrice ?? row.transactionPrice,
        statusText: statusLabel(row, kind),
        timeSortValue: kind === 'transactions' ? dateSortValue(row.modifyTime || row.listedTime) : (row.removeDays ?? -1),
      }));
    }

    function salesColumns(kind) {
      const timeTitle = kind === 'transactions' ? '时间' : '有效期';
      return [
        {
          title: '记录', field: 'id', sorter: 'number', width: 156,
          formatter: cell => {
            const row = cell.getRow().getData();
            const holder = kind === 'transactions'
              ? `卖家 ${escapeHtml(row.customerName || '-')}<br>买家 ${escapeHtml(row.buyerName || '-')}`
              : `持有者 ${escapeHtml(row.customerName || '-')}`;
            return `<div class="d-flex align-items-center gap-2"><img class="sales-cover" src="${escapeHtml(row.coverUrl || '')}" onerror="this.style.visibility='hidden'"><div><div class="fw-semibold">#${escapeHtml(row.id)}</div><div class="text-muted small">${holder}</div></div></div>`;
          },
        },
        {
          title: '商品 / Token', field: 'tokenId', sorter: compareTokenIds, minWidth: 190,
          formatter: cell => {
            const row = cell.getRow().getData();
            const tokenLabel = isEmptyToken(row.tokenId) ? '-' : row.tokenId;
            return `<div>${escapeHtml(row.goodsName || row.assetsName || '-')}</div><div class="text-muted small">Token ${escapeHtml(tokenLabel)}</div>`;
          },
        },
        { title: '总资产', field: 'totalAssetCount', sorter: 'number', hozAlign: 'right', formatter: cell => formatCount(cell.getValue()) },
        { title: '剩余资产', field: 'remainingAssetCount', sorter: 'number', hozAlign: 'right', formatter: cell => formatCount(cell.getValue()) },
        { title: kind === 'transactions' ? '成交价' : '卖价', field: 'displayPrice', sorter: 'number', hozAlign: 'right', formatter: cell => formatPrice(cell.getValue()) },
        { title: '资产单价', field: 'unitPrice', sorter: 'number', hozAlign: 'right', formatter: cell => cell.getValue() === null || cell.getValue() === undefined ? '<span class="text-muted">-</span>' : `￥${formatNumber(cell.getValue())}` },
        {
          title: timeTitle, field: 'timeSortValue', sorter: 'number', minWidth: 155,
          formatter: cell => kind === 'transactions' ? transactionTime(cell.getRow().getData()) : listingTime(cell.getRow().getData()),
        },
        {
          title: '状态', field: 'statusText', sorter: 'string', minWidth: 150,
          formatter: cell => `<span class="badge text-bg-light text-wrap">${escapeHtml(cell.getValue())}</span>`,
        },
      ];
    }

    function destroyTable() {
      if (!table) return;
      table.destroy();
      table = null;
    }

    function redrawTable() {
      if (!table) return;
      requestAnimationFrame(() => {
        if (table) table.redraw(true);
      });
    }

    function renderTable() {
      destroyTable();
      const container = document.getElementById('salesTable');
      if (!modalElement.classList.contains('show') || modalElement.offsetWidth === 0) return;
      if (typeof Tabulator !== 'function') {
        container.innerHTML = '<div class="alert alert-danger mb-0">表格组件加载失败，请检查网络后刷新页面。</div>';
        return;
      }
      const list = activeList();
      table = new Tabulator(container, {
        data: toTableRows(list.rows, state.kind),
        layout: 'fitColumns',
        pagination: true,
        paginationMode: 'local',
        paginationSize: 10,
        paginationSizeSelector: [ 10, 25, 50, 100 ],
        movableColumns: true,
        placeholder: list.error ? `加载失败：${list.error}` : '正在读取列表...',
        columns: salesColumns(state.kind),
      });
      redrawTable();
    }

    function appendRows(kind, rows) {
      if (kind !== state.kind || !rows.length) return;
      if (!table || !table.getData().length) {
        renderTable();
        return;
      }
      table.addData(toTableRows(rows, kind));
      redrawTable();
    }

    function renderListStatus() {
      const list = activeList();
      const badge = document.getElementById('salesCacheBadge');
      const fetchedAt = document.getElementById('salesFetchedAt');
      const progress = document.getElementById('salesProgress');
      if (list.error) {
        badge.className = 'badge text-bg-danger';
        badge.textContent = '加载失败';
        fetchedAt.textContent = '';
        progress.textContent = list.error;
        return;
      }
      if (list.total === null) {
        badge.className = 'badge text-bg-secondary';
        badge.textContent = '等待读取';
        fetchedAt.textContent = '';
        progress.textContent = '后台将以 350ms 间隔读取全部分页；完整读取后可进行全量排序。';
        return;
      }
      const source = list.freshPages && list.cachedPages ? '缓存与刚刚拉取'
        : list.freshPages ? '刚刚拉取' : '缓存数据';
      badge.className = `badge ${list.freshPages ? 'text-bg-primary' : 'text-bg-secondary'}`;
      badge.textContent = source;
      fetchedAt.textContent = list.fetchedAt ? `最近获取于 ${formatDate(list.fetchedAt)}` : '';
      progress.textContent = list.done
        ? `已完整载入 ${list.rows.length} / ${list.total} 条（${list.loadedPages} 页）；点击任意表头可对全量数据排序。`
        : `正在读取第 ${list.nextPage} 页；已载入 ${list.rows.length} / ${list.total} 条（${list.loadedPages} 页）。当前排序会在数据继续到达时更新。`;
    }

    function resetLists() {
      state.lists.listings = createListState('listings');
      state.lists.transactions = createListState('transactions');
    }

    function isCurrentRequest(requestId) {
      return state.assetId !== null && state.requestId === requestId;
    }

    function wait(milliseconds) {
      return new Promise(resolve => setTimeout(resolve, milliseconds));
    }

    async function fetchNextPage(kind, forceRefresh, requestId) {
      const list = state.lists[kind];
      const requestedPage = list.nextPage;
      const endpoint = kind === 'transactions' ? 'transactions' : 'listings';
      const params = new URLSearchParams({ pageCount: requestedPage, pageSize: PREFETCH_PAGE_SIZE });
      if (forceRefresh) params.set('refresh', 'true');
      try {
        const { data } = await fetchJson(`/api/assets/${state.assetId}/${endpoint}?${params}`, undefined, 30000);
        if (!isCurrentRequest(requestId)) return;
        if (!data.success) {
          list.error = data.message || '目标平台列表读取失败';
          list.done = true;
          renderListStatus();
          renderTable();
          return;
        }
        const pageRows = Array.isArray(data.rows) ? data.rows : [];
        const uniqueRows = pageRows.filter(row => {
          const key = String(row.id ?? `${row.goodsChainId}-${row.tokenId}`);
          if (list.rowIds.has(key)) return false;
          list.rowIds.add(key);
          return true;
        });
        list.rows.push(...uniqueRows);
        list.total = Number.isFinite(Number(data.total)) ? Number(data.total) : 0;
        list.loadedPages += 1;
        list.nextPage = requestedPage + 1;
        list.cachedPages += data.cached ? 1 : 0;
        list.freshPages += data.cached ? 0 : 1;
        list.fetchedAt = data.fetchedAt || list.fetchedAt;
        const pageSize = Number(data.pageSize) || PREFETCH_PAGE_SIZE;
        list.done = !pageRows.length || list.rows.length >= list.total || pageRows.length < pageSize;
        appendRows(kind, uniqueRows);
        renderListStatus();
      } catch (error) {
        if (!isCurrentRequest(requestId)) return;
        list.error = error.message || '列表请求失败';
        list.done = true;
        renderListStatus();
        renderTable();
      }
    }

    async function prefetchAll(forceRefresh, requestId) {
      const kinds = [ 'listings', 'transactions' ];
      while (isCurrentRequest(requestId)) {
        let hasPendingList = false;
        for (const kind of kinds) {
          if (state.lists[kind].done) continue;
          hasPendingList = true;
          await fetchNextPage(kind, forceRefresh, requestId);
          if (!isCurrentRequest(requestId)) return;
          if (kinds.some(item => !state.lists[item].done)) await wait(PREFETCH_INTERVAL_MS);
        }
        if (!hasPendingList) return;
      }
    }

    function startPrefetch(forceRefresh) {
      state.requestId += 1;
      const requestId = state.requestId;
      resetLists();
      renderTable();
      renderListStatus();
      prefetchAll(forceRefresh, requestId);
    }

    function selectSalesKind(kind) {
      state.kind = kind;
      document.querySelectorAll('.sales-kind-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.kind === kind));
      renderTable();
      renderListStatus();
    }

    function open({ assetId, name, targetAssetId }) {
      state.assetId = Number(assetId);
      state.kind = 'listings';
      document.getElementById('salesTitle').textContent = `${name} · 交易明细`;
      document.getElementById('salesMeta').textContent = `目标资产 ID：${targetAssetId}；表格加载完毕后可按任意列全量排序。`;
      selectSalesKind('listings');
      modal.show();
      startPrefetch(false);
    }

    document.querySelectorAll('.sales-kind-tab').forEach(tab => tab.addEventListener('click', () => selectSalesKind(tab.dataset.kind)));
    document.getElementById('refreshSales').addEventListener('click', () => {
      if (state.assetId !== null) startPrefetch(true);
    });
    modalElement.addEventListener('shown.bs.modal', () => {
      if (!table) renderTable();
      redrawTable();
    });
    modalElement.addEventListener('hidden.bs.modal', () => {
      state.requestId += 1;
      state.assetId = null;
      destroyTable();
    });

    return { open, selectKind: selectSalesKind, close: () => modal.hide() };
  }

  window.SalesModal = { create, compareTokenIds };
})();
