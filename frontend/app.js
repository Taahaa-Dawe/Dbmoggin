/* ============================================================
   dbmoggin — frontend application
   ============================================================ */

// ---- Theme ----
function initTheme() {
  var saved = localStorage.getItem('dbmoggin-theme');
  if (saved) {
    if (saved === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
  } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  updateThemeColor();
}

function toggleTheme() {
  var current = document.documentElement.getAttribute('data-theme');
  var next = current === 'dark' ? 'light' : 'dark';
  if (next === 'light') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  localStorage.setItem('dbmoggin-theme', next);
  updateThemeColor();
  // Re-render map nodes to update domain colors for theme
  if (state.activeView === 'map' && mapState.initialized && mapState.nodes.length) {
    mapState.domains = detectDomains(mapState.nodes);
    renderDomainLegend();
    mapRenderNodes(new Set());
  }
}

function updateThemeColor() {
  var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.content = isDark ? '#1f1f23' : '#f5f5f4';
  }
  var arrowPath = document.querySelector('#arrow-marker path');
  if (arrowPath) {
    arrowPath.setAttribute('fill', isDark ? '#6b6b76' : '#9ca3af');
  }
  var purplePath = document.querySelector('#arrow-marker-purple path');
  if (purplePath) {
    purplePath.setAttribute('fill', isDark ? '#a78bfa' : '#7c3aed');
  }
  var tealPath = document.querySelector('#arrow-marker-teal path');
  if (tealPath) {
    tealPath.setAttribute('fill', isDark ? '#5eead4' : '#0d9488');
  }
}

initTheme();

// ---- State ----
var state = {
  schema: null,
  expanded: new Set(),
  peeked: {},
  peekLoading: new Set(),
  filter: '',
  activeView: localStorage.getItem('dbmoggin-view') || 'map',
};

function tableKey(schema, name) { return schema + '.' + name; }

// ---- SVG icons (inline, tiny) ----
var ICON = {
  chevron: '<svg class="tcard-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 4l4 4-4 4"/></svg>',
  rows: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4h12M2 8h12M2 12h12"/></svg>',
  close: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
};

// ---- Helpers ----
function escapeHtml(str) {
  var d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

function formatValue(v) {
  if (v === null || v === undefined) return '<span class="null-val">null</span>';
  if (typeof v === 'object') return escapeHtml(JSON.stringify(v));
  var s = String(v);
  if (s.length > 200) s = s.slice(0, 200) + '\u2026';
  return escapeHtml(s);
}

function fkCount(table) {
  var n = 0;
  for (var i = 0; i < table.columns.length; i++) {
    if (table.columns[i].fk) n++;
  }
  return n;
}

// ---- Stats ----
function updateStats() {
  var s = state.schema.stats;
  document.getElementById('stat-tables').textContent = s.table_count + ' tables';
  document.getElementById('stat-cols').textContent = s.column_count + ' cols';
  document.getElementById('stat-rels').textContent = s.relationship_count + ' rels';
}

// ---- Connections helpers ----
function getOutgoingConnections(table) {
  var out = [];
  for (var i = 0; i < table.columns.length; i++) {
    var c = table.columns[i];
    if (c.fk) {
      out.push({
        table: c.fk.table,
        schema: c.fk.schema || table.schema,
        column: c.fk.column,
        via: c.name,
      });
    }
  }
  return out;
}

function getIncomingConnections(table) {
  if (!state.schema || !state.schema.relationships) return [];
  var incoming = [];
  var rels = state.schema.relationships;
  for (var i = 0; i < rels.length; i++) {
    var r = rels[i];
    if (r.to_table === table.name && r.to_schema === table.schema) {
      if (r.from_table === table.name && r.from_schema === table.schema) continue;
      incoming.push({
        table: r.from_table,
        schema: r.from_schema,
        column: r.from_column,
      });
    }
  }
  return incoming;
}

// ---- Schema fetch ----
async function loadSchema(refresh) {
  var url = refresh ? '/api/schema?refresh=true' : '/api/schema';
  try {
    var resp = await fetch(url);
    if (resp.status === 503) return;
    if (!resp.ok) throw new Error('API returned ' + resp.status);
    state.schema = await resp.json();
    updateStats();
    if (state.activeView === 'list') renderTables();
    if (state.activeView === 'map') mapUpdateSchema();
  } catch (err) {
    document.getElementById('table-list').innerHTML =
      '<div class="msg error">' +
      '<span class="msg-icon">!</span>' +
      'Failed to load schema. Is the backend running?<br>' +
      escapeHtml(err.message) + '</div>';
  }
}

// ---- Render ----
function renderTables() {
  var container = document.getElementById('table-list');
  if (!state.schema || !state.schema.tables.length) {
    container.innerHTML = '<div class="msg"><span class="msg-icon">&mdash;</span>No tables found</div>';
    return;
  }

  var filter = state.filter.toLowerCase();
  var tables = state.schema.tables.filter(function(t) {
    return t.name.toLowerCase().indexOf(filter) !== -1 ||
           t.schema.toLowerCase().indexOf(filter) !== -1;
  });

  if (!tables.length) {
    container.innerHTML = '<div class="msg">No tables matching \u201c' + escapeHtml(state.filter) + '\u201d</div>';
    return;
  }

  var html = '';
  for (var i = 0; i < tables.length; i++) {
    var t = tables[i];
    var key = tableKey(t.schema, t.name);
    var isOpen = state.expanded.has(key);
    var fks = fkCount(t);

    html += '<div class="tcard' + (isOpen ? ' open' : '') + '" id="tcard-' + escapeHtml(key) + '">';

    html += '<div class="tcard-head" onclick="toggleTable(\'' + escapeHtml(key) + '\')">';
    html += ICON.chevron;
    if (t.schema !== 'public') {
      html += '<span class="tcard-schema">' + escapeHtml(t.schema) + '</span>';
    }
    html += '<span class="tcard-name">' + escapeHtml(t.name) + '</span>';
    html += '<span class="tcard-meta">';
    if (fks > 0) {
      html += '<span class="tcard-fk-badge">' + fks + ' FK' + (fks > 1 ? 's' : '') + '</span>';
    }
    html += '<span class="tcard-info">' + t.columns.length + ' cols</span>';
    html += '<span class="tcard-info">~' + t.estimated_rows + '</span>';
    html += '</span>';
    html += '</div>';

    html += '<div class="tcard-body"><div class="tcard-inner">';
    html += renderColumns(t);
    html += renderConnections(t);
    html += renderPeek(t);
    html += '</div></div>';

    html += '</div>';
  }

  container.innerHTML = html;
}

function renderColumns(t) {
  var html = '<table class="col-table"><thead><tr>';
  html += '<th>Column</th><th>Type</th><th>Constraints</th><th>Default</th>';
  html += '</tr></thead><tbody>';

  for (var i = 0; i < t.columns.length; i++) {
    var c = t.columns[i];
    var typeStr = c.type;
    if (c.max_length) typeStr += '(' + c.max_length + ')';

    html += '<tr>';
    html += '<td class="col-name">' + escapeHtml(c.name) + '</td>';
    html += '<td class="col-type">' + escapeHtml(typeStr) + '</td>';
    html += '<td><span class="col-constraints">';

    if (c.is_pk) {
      html += '<span class="badge-pk">PK</span>';
    }
    if (c.fk) {
      html += '<span class="badge-fk" onclick="event.stopPropagation(); scrollToTable(\'' +
              escapeHtml(c.fk.schema || t.schema) + '\', \'' + escapeHtml(c.fk.table) + '\')">' +
              'FK \u2192 ' + escapeHtml(c.fk.table + '.' + c.fk.column) + '</span>';
    }
    if (c.nullable && !c.is_pk) {
      html += '<span class="badge-null">null</span>';
    }

    html += '</span></td>';
    html += '<td class="col-default">' + (c.default ? escapeHtml(c.default) : '') + '</td>';
    html += '</tr>';
  }

  html += '</tbody></table>';
  return html;
}

function renderConnections(t) {
  var outgoing = getOutgoingConnections(t);
  var incoming = getIncomingConnections(t);

  if (outgoing.length === 0 && incoming.length === 0) return '';

  var html = '<div class="connections-section">';
  html += '<div class="connections-title">Connections</div>';
  html += '<div class="connections-list">';

  for (var i = 0; i < outgoing.length; i++) {
    var o = outgoing[i];
    html += '<div class="conn-link outgoing" onclick="scrollToTable(\'' +
            escapeHtml(o.schema) + '\', \'' + escapeHtml(o.table) + '\')">';
    html += '<span class="conn-link-arrow">\u2192</span>';
    html += escapeHtml(o.table);
    html += '<span class="conn-link-via">via ' + escapeHtml(o.via) + '</span>';
    html += '</div>';
  }

  for (var i = 0; i < incoming.length; i++) {
    var inc = incoming[i];
    html += '<div class="conn-link incoming" onclick="scrollToTable(\'' +
            escapeHtml(inc.schema) + '\', \'' + escapeHtml(inc.table) + '\')">';
    html += '<span class="conn-link-arrow">\u2190</span>';
    html += escapeHtml(inc.table + '.' + inc.column);
    html += '</div>';
  }

  html += '</div></div>';
  return html;
}

function renderPeek(t) {
  var key = tableKey(t.schema, t.name);
  var html = '';

  html += '<div class="peek-actions">';
  if (state.peeked[key]) {
    html += '<button class="peek-btn" onclick="event.stopPropagation(); peekData(\'' +
            escapeHtml(t.schema) + '\', \'' + escapeHtml(t.name) + '\')">' +
            ICON.rows + ' Refresh data</button>';
  } else {
    html += '<button class="peek-btn" onclick="event.stopPropagation(); peekData(\'' +
            escapeHtml(t.schema) + '\', \'' + escapeHtml(t.name) + '\')">' +
            ICON.rows + ' Peek data</button>';
  }
  html += '</div>';

  if (state.peekLoading.has(key)) {
    html += '<div class="peek-loading">Loading data\u2026</div>';
    return html;
  }

  if (state.peeked[key]) {
    var preview = state.peeked[key];

    html += '<div class="peek-section">';
    html += '<div class="peek-header">';
    html += '<span class="peek-title">Data preview</span>';
    html += '<button class="peek-close" onclick="event.stopPropagation(); closePeek(\'' +
            escapeHtml(key) + '\')">' + ICON.close + '</button>';
    html += '</div>';

    if (preview.rows.length === 0) {
      html += '<div class="peek-loading">No rows in this table.</div>';
    } else {
      html += '<div class="data-table-wrap"><table class="data-table"><thead><tr>';
      for (var i = 0; i < preview.columns.length; i++) {
        html += '<th>' + escapeHtml(preview.columns[i]) + '</th>';
      }
      html += '</tr></thead><tbody>';
      for (var r = 0; r < preview.rows.length; r++) {
        html += '<tr>';
        for (var ci = 0; ci < preview.columns.length; ci++) {
          html += '<td>' + formatValue(preview.rows[r][preview.columns[ci]]) + '</td>';
        }
        html += '</tr>';
      }
      html += '</tbody></table></div>';

      var t2 = state.schema.tables.find(function(tb) {
        return tb.schema === preview.schema && tb.name === preview.table;
      });
      var est = t2 ? t2.estimated_rows : '?';
      html += '<div class="peek-footer">Showing ' + preview.row_count + ' of ~' + est + ' rows</div>';
    }
    html += '</div>';
  }

  return html;
}

// ---- Interactions ----
function toggleTable(key) {
  if (state.expanded.has(key)) {
    state.expanded.delete(key);
  } else {
    state.expanded.add(key);
  }
  renderTables();
}

async function peekData(schema, table) {
  var key = tableKey(schema, table);
  state.peekLoading.add(key);
  renderTables();

  try {
    var resp = await fetch('/api/preview/' + encodeURIComponent(schema) + '/' + encodeURIComponent(table));
    if (!resp.ok) throw new Error('API returned ' + resp.status);
    state.peeked[key] = await resp.json();
  } catch (err) {
    state.peeked[key] = { columns: [], rows: [], row_count: 0, schema: schema, table: table, limit: 5, has_more: false };
  }

  state.peekLoading.delete(key);
  renderTables();
}

function closePeek(key) {
  delete state.peeked[key];
  renderTables();
}

function scrollToTable(schema, table) {
  var key = tableKey(schema, table);

  if (!state.expanded.has(key)) {
    state.expanded.add(key);
    renderTables();
  }

  var el = document.getElementById('tcard-' + key);
  if (!el) return;

  el.scrollIntoView({ behavior: 'smooth', block: 'center' });

  el.classList.add('fk-flash');
  setTimeout(function() { el.classList.remove('fk-flash'); }, 700);
}

function filterTables() {
  state.filter = document.getElementById('search-input').value;
  renderTables();
}

// ---- Keyboard shortcuts ----
document.addEventListener('keydown', function(e) {
  var active = document.activeElement;
  var isInput = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');

  // "/" to focus search (works in both views)
  if (e.key === '/' && !isInput) {
    e.preventDefault();
    if (state.activeView === 'map') {
      document.getElementById('map-search-input').focus();
    } else {
      var navFocused = document.querySelector('.tcard.nav-focus');
      if (navFocused) navFocused.classList.remove('nav-focus');
      document.getElementById('search-input').focus();
    }
    return;
  }

  // Escape handling
  if (e.key === 'Escape') {
    // Map view: exit focus mode, clear map search, close peek
    if (state.activeView === 'map') {
      if (isInput && active.id === 'map-search-input') {
        active.blur();
        if (mapState.mapSearchFilter) {
          mapState.mapSearchFilter = '';
          active.value = '';
          mapApplySearchFilter();
        }
        return;
      }
      if (mapState.focusedNodeId) {
        mapExitFocus();
        return;
      }
      if (mapState.peekNodeId) {
        closeMapPeek();
        return;
      }
      return;
    }
    // List view
    if (isInput) {
      active.blur();
      if (state.filter) {
        state.filter = '';
        document.getElementById('search-input').value = '';
        renderTables();
      }
      return;
    }
    var hadPeeks = Object.keys(state.peeked).length > 0;
    state.peeked = {};
    if (hadPeeks) renderTables();
    return;
  }

  // Map search: Enter to navigate to match
  if (e.key === 'Enter' && isInput && active.id === 'map-search-input') {
    e.preventDefault();
    mapSearchNavigate();
    return;
  }

  // List-only shortcuts below
  if (state.activeView !== 'list') return;

  // j/k vim-style navigation
  if ((e.key === 'j' || e.key === 'k') && !isInput) {
    e.preventDefault();
    var cards = document.querySelectorAll('.tcard');
    if (!cards.length) return;
    var focused = document.querySelector('.tcard.nav-focus');
    var idx = -1;
    if (focused) {
      for (var ci = 0; ci < cards.length; ci++) {
        if (cards[ci] === focused) { idx = ci; break; }
      }
    }
    if (focused) focused.classList.remove('nav-focus');
    if (e.key === 'j') idx = Math.min(idx + 1, cards.length - 1);
    else idx = Math.max(idx - 1, 0);
    cards[idx].classList.add('nav-focus');
    cards[idx].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }

  // Enter to toggle nav-focused table
  if (e.key === 'Enter' && !isInput) {
    var focused = document.querySelector('.tcard.nav-focus');
    if (focused) {
      var key = focused.id.replace('tcard-', '');
      toggleTable(key);
    }
    return;
  }
});

// ---- WebSocket real-time sync ----
var ws = null;
var reconnectAttempts = 0;
var MAX_RECONNECT_ATTEMPTS = 10;
var RECONNECT_DELAY_MS = 2000;

function connectWebSocket() {
  var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  var wsUrl = protocol + '//' + window.location.host + '/ws/schema';

  showConnectionStatus('connecting', 'connecting\u2026');
  ws = new WebSocket(wsUrl);

  ws.onopen = function() {
    var wasReconnecting = reconnectAttempts > 0;
    reconnectAttempts = 0;
    showConnectionStatus('live', 'live');
    if (wasReconnecting) {
      var el = document.getElementById('conn-status');
      if (el) {
        el.classList.add('reconnected-flash');
        setTimeout(function() { el.classList.remove('reconnected-flash'); }, 1500);
      }
    }
  };

  ws.onmessage = function(event) {
    var data = JSON.parse(event.data);

    if (data.type === 'connected') {
      if (data.schema) {
        state.schema = data.schema;
        updateStats();
      }
      if (data.connection) {
        updateConnInfo(data.connection);
      }
      showApp();
      if (state.schema) {
        if (state.activeView === 'list') renderTables();
        if (state.activeView === 'map') mapUpdateSchema();
      }
    } else if (data.type === 'disconnected') {
      showConnectionPage();
    } else if (data.type === 'schema_full' || data.type === 'schema_update') {
      state.schema = data.schema;
      updateStats();
      if (state.activeView === 'list') renderTables();
      if (state.activeView === 'map') mapUpdateSchema();

      if (data.type === 'schema_update' && data.trigger) {
        showToast(
          (data.trigger.tag || 'DDL change') +
          ' on ' + (data.trigger.object_identity || 'unknown')
        );
      }
    }
  };

  ws.onclose = function() {
    showConnectionStatus('disconnected', 'disconnected');
    if (reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
      reconnectAttempts++;
      setTimeout(connectWebSocket, RECONNECT_DELAY_MS * reconnectAttempts);
    }
  };

  ws.onerror = function() {};
}

function showConnectionStatus(status, text) {
  var el = document.getElementById('conn-status');
  if (!el) return;
  el.className = 'conn-status ' + status;
  el.innerHTML = '<span class="conn-dot"></span>' + escapeHtml(text);
}

// ---- Toast system ----
var toastContainer = null;
var activeToasts = [];

function showToast(message) {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }

  while (activeToasts.length >= 3) {
    var old = activeToasts.shift();
    if (old.parentNode) old.remove();
  }

  var toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = '<span class="toast-label">Schema updated</span>' + escapeHtml(message);
  toastContainer.appendChild(toast);
  activeToasts.push(toast);

  requestAnimationFrame(function() { toast.classList.add('show'); });

  setTimeout(function() {
    toast.classList.remove('show');
    setTimeout(function() {
      if (toast.parentNode) toast.remove();
      var idx = activeToasts.indexOf(toast);
      if (idx !== -1) activeToasts.splice(idx, 1);
    }, 300);
  }, 3000);
}

// ---- View toggle ----
function switchView(view) {
  state.activeView = view;
  localStorage.setItem('dbmoggin-view', view);

  var listMain = document.querySelector('.main');
  var mapContainer = document.getElementById('map-container');
  var btns = document.querySelectorAll('.view-btn');

  for (var i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-view') === view);
  }

  if (view === 'map') {
    listMain.style.display = 'none';
    mapContainer.style.display = 'block';
    if (state.schema) mapUpdateSchema();
  } else {
    listMain.style.display = 'block';
    mapContainer.style.display = 'none';
    closeMapPeek();
    if (state.schema) renderTables();
  }
}

// ============================================================
// Schema Map (D3 force graph)
// ============================================================

var mapState = {
  simulation: null,
  svgSel: null,
  zoomBehavior: null,
  zoomGroup: null,
  nodes: [],
  links: [],
  nodeMap: {},
  expandedNodes: new Set(),
  sampleCache: {},
  currentTransform: d3.zoomIdentity,
  hoveredNodeId: null,
  initialized: false,
  peekNodeId: null,
  layout: localStorage.getItem('dbmoggin-layout') || 'flow',
  animatingLayout: false,
  // Focus mode
  focusedNodeId: null,
  // Keys-only toggle
  keysOnly: localStorage.getItem('dbmoggin-keys-only') === 'true',
  // Standalone collapse
  standaloneCollapsed: localStorage.getItem('dbmoggin-standalone-collapsed') !== 'false',
  standaloneSepY: null,
  standaloneNodeIds: new Set(),
  // Minimap
  minimapVisible: localStorage.getItem('dbmoggin-minimap') !== 'false',
  // Domain colors
  domains: null,
  // Map search
  mapSearchFilter: '',
};

// ---- Domain color palette ----
var domainColors = [
  { bg: 'rgba(124, 58, 237, 0.08)', border: 'rgba(124, 58, 237, 0.2)', label: '#7c3aed' },
  { bg: 'rgba(20, 184, 166, 0.08)', border: 'rgba(20, 184, 166, 0.2)', label: '#14b8a6' },
  { bg: 'rgba(234, 88, 12, 0.08)', border: 'rgba(234, 88, 12, 0.2)', label: '#ea580c' },
  { bg: 'rgba(37, 99, 235, 0.08)', border: 'rgba(37, 99, 235, 0.2)', label: '#2563eb' },
  { bg: 'rgba(220, 38, 38, 0.08)', border: 'rgba(220, 38, 38, 0.2)', label: '#dc2626' },
  { bg: 'rgba(22, 163, 74, 0.08)', border: 'rgba(22, 163, 74, 0.2)', label: '#16a34a' },
  { bg: 'rgba(202, 138, 4, 0.08)', border: 'rgba(202, 138, 4, 0.2)', label: '#ca8a04' },
  { bg: 'rgba(168, 85, 247, 0.08)', border: 'rgba(168, 85, 247, 0.2)', label: '#a855f7' },
];

var domainColorsDark = [
  { bg: 'rgba(124, 58, 237, 0.12)', border: 'rgba(124, 58, 237, 0.25)', label: '#a78bfa' },
  { bg: 'rgba(20, 184, 166, 0.12)', border: 'rgba(20, 184, 166, 0.25)', label: '#5eead4' },
  { bg: 'rgba(234, 88, 12, 0.12)', border: 'rgba(234, 88, 12, 0.25)', label: '#fb923c' },
  { bg: 'rgba(37, 99, 235, 0.12)', border: 'rgba(37, 99, 235, 0.25)', label: '#60a5fa' },
  { bg: 'rgba(220, 38, 38, 0.12)', border: 'rgba(220, 38, 38, 0.25)', label: '#f87171' },
  { bg: 'rgba(22, 163, 74, 0.12)', border: 'rgba(22, 163, 74, 0.25)', label: '#4ade80' },
  { bg: 'rgba(202, 138, 4, 0.12)', border: 'rgba(202, 138, 4, 0.25)', label: '#fbbf24' },
  { bg: 'rgba(168, 85, 247, 0.12)', border: 'rgba(168, 85, 247, 0.25)', label: '#c084fc' },
];

function detectDomains(nodes) {
  var prefixCounts = {};
  nodes.forEach(function(n) {
    var parts = n.name.split('_');
    if (parts.length > 1) {
      var prefix = parts[0];
      if (!prefixCounts[prefix]) prefixCounts[prefix] = [];
      prefixCounts[prefix].push(n.name);
    }
  });

  var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  var palette = isDark ? domainColorsDark : domainColors;
  var domains = {};
  var colorIndex = 0;
  var keys = Object.keys(prefixCounts).sort(function(a, b) {
    return prefixCounts[b].length - prefixCounts[a].length;
  });
  keys.forEach(function(prefix) {
    var tableNames = prefixCounts[prefix];
    if (tableNames.length >= 2) {
      domains[prefix] = {
        color: palette[colorIndex % palette.length],
        tables: tableNames,
      };
      colorIndex++;
    }
  });
  return domains;
}

function getDomainColor(nodeName) {
  if (!mapState.domains) return null;
  var parts = nodeName.split('_');
  if (parts.length < 2) return null;
  var prefix = parts[0];
  var d = mapState.domains[prefix];
  return d ? d.color : null;
}

function renderDomainLegend() {
  var legend = document.getElementById('domain-legend');
  var body = document.getElementById('domain-legend-body');
  if (!mapState.domains || Object.keys(mapState.domains).length === 0) {
    legend.style.display = 'none';
    return;
  }
  legend.style.display = '';
  var html = '';
  var keys = Object.keys(mapState.domains);
  keys.forEach(function(prefix) {
    var d = mapState.domains[prefix];
    html += '<div class="domain-legend-item">';
    html += '<span class="domain-legend-swatch" style="background:' + d.color.border + '"></span>';
    html += '<span>' + escapeHtml(prefix) + ' (' + d.tables.length + ')</span>';
    html += '</div>';
  });
  body.innerHTML = html;
}

function toggleDomainLegend() {
  var legend = document.getElementById('domain-legend');
  legend.classList.toggle('expanded');
}

// ---- Graph data ----
function buildGraphData(schemaData) {
  var nodes = schemaData.tables.map(function(t) {
    var id = t.schema + '.' + t.name;
    var existing = mapState.nodeMap[id];
    return {
      id: id,
      schema: t.schema,
      name: t.name,
      columns: t.columns,
      approxRows: t.estimated_rows,
      expanded: mapState.expandedNodes.has(id),
      x: existing ? existing.x : undefined,
      y: existing ? existing.y : undefined,
      fx: existing ? existing.fx : undefined,
      fy: existing ? existing.fy : undefined,
    };
  });

  var nodeIds = new Set(nodes.map(function(n) { return n.id; }));
  var links = [];
  if (schemaData.relationships) {
    for (var i = 0; i < schemaData.relationships.length; i++) {
      var r = schemaData.relationships[i];
      var src = r.from_schema + '.' + r.from_table;
      var tgt = r.to_schema + '.' + r.to_table;
      if (nodeIds.has(src) && nodeIds.has(tgt)) {
        links.push({
          source: src,
          target: tgt,
          fromColumn: r.from_column,
          toColumn: r.to_column,
          constraint: r.constraint_name || '',
        });
      }
    }
  }
  return { nodes: nodes, links: links };
}

function shortenType(type) {
  var map = {
    'character varying': 'varchar',
    'character': 'char',
    'timestamp with time zone': 'timestamptz',
    'timestamp without time zone': 'timestamp',
    'time with time zone': 'timetz',
    'time without time zone': 'time',
    'double precision': 'float8',
    'boolean': 'bool',
    'integer': 'int',
    'bigint': 'int8',
    'smallint': 'int2',
    'real': 'float4',
    'USER-DEFINED': 'custom',
    'ARRAY': 'array',
  };
  var shortened = type;
  var keys = Object.keys(map);
  for (var i = 0; i < keys.length; i++) {
    if (shortened.indexOf(keys[i]) === 0) {
      shortened = shortened.replace(keys[i], map[keys[i]]);
      break;
    }
  }
  return shortened;
}

function truncateText(text, maxChars) {
  if (!text) return '';
  var str = String(text);
  if (str.length <= maxChars) return str;
  return str.substring(0, maxChars - 2) + '..';
}

// ---- Keys-only column filtering ----
function getVisibleColumns(node) {
  if (!mapState.keysOnly) return node.columns;
  return node.columns.filter(function(c) { return c.is_pk || c.fk; });
}

function getHiddenColCount(node) {
  if (!mapState.keysOnly) return 0;
  return node.columns.length - getVisibleColumns(node).length;
}

function getNodeWidth(node) {
  var nameLen = node.name.length;
  var w = Math.max(160, nameLen * 9 + 60);
  if (node.expanded) w = Math.max(w, 300);
  return Math.min(w, node.expanded ? 380 : 280);
}

function getNodeHeight(node) {
  if (!node.expanded) return 48;
  var visCols = getVisibleColumns(node);
  var hiddenCount = getHiddenColCount(node);
  var moreRow = hiddenCount > 0 ? 22 : 0;
  return 48 + 1 + 8 + visCols.length * 22 + moreRow + 8;
}

function getCollisionRadius(node) {
  var w = getNodeWidth(node);
  var h = getNodeHeight(node);
  return Math.sqrt(w * w + h * h) / 2 + 10;
}

function setKeysOnly(val) {
  mapState.keysOnly = val;
  localStorage.setItem('dbmoggin-keys-only', val ? 'true' : 'false');
  updateKeysOnlyUI();
  if (mapState.nodes.length) {
    mapRenderNodes(new Set());
    if (mapState.layout === 'flow') {
      mapUpdatePositions();
      mapUpdateLinkPaths();
    } else if (mapState.simulation) {
      mapState.simulation.force('collision').radius(function(nd) { return getCollisionRadius(nd); });
      mapState.simulation.alpha(0.3).restart();
    }
    minimapUpdate();
  }
}

function updateKeysOnlyUI() {
  var btns = document.querySelectorAll('.cols-toggle-btn');
  for (var i = 0; i < btns.length; i++) {
    var mode = btns[i].getAttribute('data-mode');
    btns[i].classList.toggle('active', mapState.keysOnly ? mode === 'keys' : mode === 'all');
  }
}

// ---- Map init ----
function mapInit() {
  if (mapState.initialized) return;
  mapState.initialized = true;

  var svg = d3.select('#schema-map');
  mapState.svgSel = svg;
  mapState.zoomGroup = svg.select('.zoom-group');

  mapState.zoomBehavior = d3.zoom()
    .scaleExtent([0.2, 3])
    .on('zoom', function(event) {
      mapState.currentTransform = event.transform;
      mapState.zoomGroup.attr('transform', event.transform);
      updateZoomLevel();
      minimapUpdate();
    });

  svg.call(mapState.zoomBehavior);

  // Click background to exit focus mode
  svg.on('click', function(event) {
    if (event.target === svg.node() || event.target.closest('.zoom-group') === mapState.zoomGroup.node()) {
      // Only if clicking the SVG background (not a node)
      if (!event.target.closest('.node-group') && !event.target.closest('.standalone-header-group')) {
        if (mapState.focusedNodeId) {
          mapExitFocus();
        }
      }
    }
  });

  // Create layers
  mapState.zoomGroup.append('g').attr('class', 'links-layer');
  mapState.zoomGroup.append('g').attr('class', 'nodes-layer');

  // Init minimap visibility
  var mm = document.getElementById('minimap');
  if (!mapState.minimapVisible) mm.classList.add('hidden');

  // Init keys-only UI
  updateKeysOnlyUI();
}

function mapUpdateSchema() {
  mapInit();

  var data = buildGraphData(state.schema);
  var oldNodeIds = new Set(mapState.nodes.map(function(n) { return n.id; }));

  var addedIds = new Set();
  data.nodes.forEach(function(n) {
    if (!oldNodeIds.has(n.id)) addedIds.add(n.id);
  });

  mapState.nodes = data.nodes;
  mapState.links = data.links;
  mapState.nodeMap = {};
  mapState.nodes.forEach(function(n) { mapState.nodeMap[n.id] = n; });

  // Compute domains for color coding
  mapState.domains = detectDomains(mapState.nodes);
  renderDomainLegend();

  var svg = document.getElementById('schema-map');
  var w = svg.clientWidth;
  var h = svg.clientHeight;
  var isFirstRender = addedIds.size === mapState.nodes.length && mapState.nodes.length > 0;

  updateLayoutToggleUI();

  if (mapState.layout === 'flow') {
    if (mapState.simulation) {
      mapState.simulation.stop();
      mapState.simulation = null;
    }

    mapState.nodes.forEach(function(n) {
      if (n.x === undefined) {
        n.x = w / 2;
        n.y = h / 2;
      }
    });

    calculateDagreLayout(mapState.nodes, mapState.links);

    var nodeMap = {};
    mapState.nodes.forEach(function(n) { nodeMap[n.id] = n; });
    mapState.links.forEach(function(l) {
      if (typeof l.source === 'string') l.source = nodeMap[l.source] || l.source;
      if (typeof l.target === 'string') l.target = nodeMap[l.target] || l.target;
    });

    mapState.nodes.forEach(function(n) {
      n.x = n.targetX !== undefined ? n.targetX : n.x;
      n.y = n.targetY !== undefined ? n.targetY : n.y;
      delete n.fx;
      delete n.fy;
    });

    mapRenderLinks();
    mapRenderNodes(addedIds);
    mapUpdatePositions();
    mapUpdateLinkPaths();
    mapUpdateStandaloneSeparator();

    if (isFirstRender) {
      setTimeout(function() { mapFitToView(); }, 100);
    }
  } else {
    mapState.nodes.forEach(function(n) {
      if (n.x === undefined) {
        n.x = w / 2 + (Math.random() - 0.5) * 100;
        n.y = h / 2 + (Math.random() - 0.5) * 100;
      }
    });

    if (mapState.simulation) {
      mapState.simulation.stop();
    }

    mapState.simulation = d3.forceSimulation(mapState.nodes)
      .force('link', d3.forceLink(mapState.links)
        .id(function(d) { return d.id; })
        .distance(200)
      )
      .force('charge', d3.forceManyBody().strength(-400))
      .force('center', d3.forceCenter(w / 2, h / 2))
      .force('collision', d3.forceCollide().radius(function(d) { return getCollisionRadius(d); }))
      .force('x', d3.forceX(w / 2).strength(0.05))
      .force('y', d3.forceY(h / 2).strength(0.05))
      .alphaDecay(0.02)
      .on('tick', mapTick);

    mapRenderLinks();
    mapRenderNodes(addedIds);

    if (isFirstRender) {
      setTimeout(function() { mapFitToView(); }, 600);
    }
  }

  minimapUpdate();

  // If we were in focus mode, re-apply
  if (mapState.focusedNodeId) {
    var fid = mapState.focusedNodeId;
    mapState.focusedNodeId = null;
    mapEnterFocus(fid);
  }
}

// ---- Dagre hierarchical layout ----
function calculateDagreLayout(nodes, links) {
  var g = new dagre.graphlib.Graph();
  g.setGraph({
    rankdir: 'TB',
    nodesep: 60,
    ranksep: 100,
    edgesep: 20,
    marginx: 40,
    marginy: 40,
    ranker: 'network-simplex',
  });
  g.setDefaultEdgeLabel(function() { return {}; });

  var connectedIds = new Set();
  links.forEach(function(l) {
    var sid = typeof l.source === 'object' ? l.source.id : l.source;
    var tid = typeof l.target === 'object' ? l.target.id : l.target;
    connectedIds.add(sid);
    connectedIds.add(tid);
  });

  var standaloneNodes = [];
  mapState.standaloneNodeIds = new Set();
  nodes.forEach(function(n) {
    var w = getNodeWidth(n);
    var h = getNodeHeight(n);
    if (connectedIds.has(n.id)) {
      g.setNode(n.id, { width: w, height: h });
    } else {
      standaloneNodes.push(n);
      mapState.standaloneNodeIds.add(n.id);
    }
  });

  links.forEach(function(l) {
    var sid = typeof l.source === 'object' ? l.source.id : l.source;
    var tid = typeof l.target === 'object' ? l.target.id : l.target;
    g.setEdge(tid, sid);
  });

  dagre.layout(g);

  nodes.forEach(function(n) {
    if (connectedIds.has(n.id)) {
      var dn = g.node(n.id);
      if (dn) {
        n.targetX = dn.x;
        n.targetY = dn.y;
      }
    }
  });

  // Place standalone nodes
  if (standaloneNodes.length > 0 && !mapState.standaloneCollapsed) {
    var maxY = 0;
    nodes.forEach(function(n) {
      if (n.targetY !== undefined && n.targetY > maxY) maxY = n.targetY;
    });
    if (maxY === 0) maxY = 100;

    var separatorY = maxY + 100;
    mapState.standaloneSepY = separatorY;

    var rowY = separatorY + 60;
    var totalW = 0;
    standaloneNodes.forEach(function(n) { totalW += getNodeWidth(n) + 40; });
    totalW -= 40;

    var graphCenterX = 0;
    var connCount = 0;
    nodes.forEach(function(n) {
      if (n.targetX !== undefined && connectedIds.has(n.id)) { graphCenterX += n.targetX; connCount++; }
    });
    graphCenterX = connCount > 0 ? graphCenterX / connCount : 400;

    var startX = graphCenterX - totalW / 2;
    var curX = startX;
    standaloneNodes.forEach(function(n) {
      var w = getNodeWidth(n);
      n.targetX = curX + w / 2;
      n.targetY = rowY;
      curX += w + 40;
    });
  } else if (standaloneNodes.length > 0 && mapState.standaloneCollapsed) {
    // Collapsed: position standalone nodes off-screen but track separator Y
    var maxY = 0;
    nodes.forEach(function(n) {
      if (n.targetY !== undefined && connectedIds.has(n.id) && n.targetY > maxY) maxY = n.targetY;
    });
    if (maxY === 0) maxY = 100;
    mapState.standaloneSepY = maxY + 60;

    // Hide standalone nodes by not giving them a visible position
    standaloneNodes.forEach(function(n) {
      n.targetX = 0;
      n.targetY = mapState.standaloneSepY + 200;
    });
  } else {
    mapState.standaloneSepY = null;
  }

  return nodes;
}

function switchMapLayout(mode) {
  if (mode === mapState.layout) return;
  mapState.layout = mode;
  localStorage.setItem('dbmoggin-layout', mode);
  updateLayoutToggleUI();

  if (!mapState.nodes.length) return;

  if (mode === 'flow') {
    if (mapState.simulation) {
      mapState.simulation.stop();
      mapState.simulation = null;
    }

    mapState.nodes.forEach(function(n) {
      delete n.fx;
      delete n.fy;
    });

    calculateDagreLayout(mapState.nodes, mapState.links);

    mapState.animatingLayout = true;
    mapState.zoomGroup.select('.nodes-layer')
      .selectAll('.node-group')
      .filter(function(d) { return !mapState.standaloneCollapsed || !mapState.standaloneNodeIds.has(d.id); })
      .transition()
      .duration(500)
      .ease(d3.easeCubicInOut)
      .attr('transform', function(d) {
        return 'translate(' + d.targetX + ',' + d.targetY + ')';
      })
      .on('end', function(d) {
        d.x = d.targetX;
        d.y = d.targetY;
      });

    var startTime = Date.now();
    var animTimer = d3.timer(function() {
      var elapsed = Date.now() - startTime;
      var t = Math.min(elapsed / 500, 1);
      t = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

      mapState.nodes.forEach(function(n) {
        if (n.targetX !== undefined) {
          var oldX = n.x, oldY = n.y;
          n._interpX = oldX + (n.targetX - oldX) * t;
          n._interpY = oldY + (n.targetY - oldY) * t;
        }
      });

      mapUpdateLinkPathsInterp();
      mapUpdateStandaloneSeparator();

      if (elapsed >= 500) {
        animTimer.stop();
        mapState.animatingLayout = false;
        mapState.nodes.forEach(function(n) {
          n.x = n.targetX !== undefined ? n.targetX : n.x;
          n.y = n.targetY !== undefined ? n.targetY : n.y;
          delete n._interpX;
          delete n._interpY;
        });
        mapUpdateLinkPaths();
        mapUpdateStandaloneSeparator();
        setTimeout(function() { mapFitToView(); }, 50);
        mapRenderNodes(new Set());
        minimapUpdate();
        return true;
      }
    });
  } else {
    mapState.standaloneSepY = null;
    mapUpdateStandaloneSeparator();

    mapState.nodes.forEach(function(n) {
      delete n.fx;
      delete n.fy;
      delete n.targetX;
      delete n.targetY;
    });

    var svg = document.getElementById('schema-map');
    var w = svg.clientWidth;
    var h = svg.clientHeight;

    mapState.simulation = d3.forceSimulation(mapState.nodes)
      .force('link', d3.forceLink(mapState.links)
        .id(function(d) { return d.id; })
        .distance(200)
      )
      .force('charge', d3.forceManyBody().strength(-400))
      .force('center', d3.forceCenter(w / 2, h / 2))
      .force('collision', d3.forceCollide().radius(function(d) { return getCollisionRadius(d); }))
      .force('x', d3.forceX(w / 2).strength(0.05))
      .force('y', d3.forceY(h / 2).strength(0.05))
      .alphaDecay(0.02)
      .alpha(0.3)
      .on('tick', mapTick);

    // Show standalone nodes in force layout (they participate in simulation)
    mapRenderNodes(new Set());
  }
}

function updateLayoutToggleUI() {
  var btns = document.querySelectorAll('.layout-btn');
  for (var i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('active', btns[i].getAttribute('data-layout') === mapState.layout);
  }
}

function mapUpdatePositions() {
  mapState.zoomGroup.select('.nodes-layer')
    .selectAll('.node-group')
    .attr('transform', function(d) { return 'translate(' + d.x + ',' + d.y + ')'; });
}

function mapUpdateLinkPaths() {
  mapState.zoomGroup.select('.links-layer')
    .selectAll('.connection-line')
    .attr('d', function(d) {
      return mapState.layout === 'flow' ? flowConnectionPath(d) : forceConnectionPath(d);
    });
}

function mapUpdateLinkPathsInterp() {
  mapState.zoomGroup.select('.links-layer')
    .selectAll('.connection-line')
    .attr('d', function(d) {
      var src = d.source;
      var tgt = d.target;
      var sx = src._interpX !== undefined ? src._interpX : src.x;
      var sy = src._interpY !== undefined ? src._interpY : src.y;
      var tx = tgt._interpX !== undefined ? tgt._interpX : tgt.x;
      var ty = tgt._interpY !== undefined ? tgt._interpY : tgt.y;
      var sh = getNodeHeight(src) / 2;
      var th = getNodeHeight(tgt) / 2;
      var midY = (sy + sh + ty - th) / 2;
      return 'M' + sx + ',' + (sy + sh) + ' C' + sx + ',' + midY + ' ' + tx + ',' + midY + ' ' + tx + ',' + (ty - th);
    });
}

function flowConnectionPath(d) {
  var src = d.source;
  var tgt = d.target;
  var parentX = tgt.x;
  var parentY = tgt.y + getNodeHeight(tgt) / 2;
  var childX = src.x;
  var childY = src.y - getNodeHeight(src) / 2;
  var midY = (parentY + childY) / 2;
  return 'M' + parentX + ',' + parentY + ' C' + parentX + ',' + midY + ' ' + childX + ',' + midY + ' ' + childX + ',' + childY;
}

function forceConnectionPath(d) {
  var sx = d.source.x, sy = d.source.y;
  var tx = d.target.x, ty = d.target.y;
  var sw = getNodeWidth(d.source) / 2;
  var tw = getNodeWidth(d.target) / 2;

  var dx = tx - sx;
  var dy = ty - sy;
  var dist = Math.sqrt(dx * dx + dy * dy) || 1;

  var sxe = sx + (dx / dist) * sw;
  var sye = sy + (dy / dist) * (getNodeHeight(d.source) / 2);
  var txe = tx - (dx / dist) * tw;
  var tye = ty - (dy / dist) * (getNodeHeight(d.target) / 2);

  var cx1 = sxe + dx * 0.3;
  var cy1 = sye;
  var cx2 = txe - dx * 0.3;
  var cy2 = tye;

  return 'M' + sxe + ',' + sye + ' C' + cx1 + ',' + cy1 + ' ' + cx2 + ',' + cy2 + ' ' + txe + ',' + tye;
}

function mapUpdateStandaloneSeparator() {
  var linksLayer = mapState.zoomGroup.select('.links-layer');

  linksLayer.selectAll('.standalone-separator').remove();
  linksLayer.selectAll('.standalone-label').remove();
  linksLayer.selectAll('.standalone-header-group').remove();

  if (mapState.standaloneSepY && mapState.layout === 'flow' && mapState.standaloneNodeIds.size > 0) {
    var minX = Infinity, maxX = -Infinity;
    mapState.nodes.forEach(function(n) {
      if (mapState.standaloneCollapsed && mapState.standaloneNodeIds.has(n.id)) return;
      var nx = n.targetX !== undefined ? n.targetX : n.x;
      var nw = getNodeWidth(n) / 2;
      if (nx - nw < minX) minX = nx - nw;
      if (nx + nw > maxX) maxX = nx + nw;
    });
    if (minX === Infinity) { minX = 0; maxX = 800; }
    var padding = 40;

    // Clickable header
    var headerG = linksLayer.append('g')
      .attr('class', 'standalone-header-group')
      .style('cursor', 'pointer')
      .on('click', function(event) {
        event.stopPropagation();
        toggleStandaloneCollapse();
      });

    var chevronChar = mapState.standaloneCollapsed ? '\u25B6' : '\u25BC';
    var headerText = chevronChar + '  Views / Standalone tables (' + mapState.standaloneNodeIds.size + ')';

    headerG.append('text')
      .attr('class', 'standalone-header-text')
      .attr('x', minX - padding)
      .attr('y', mapState.standaloneSepY - 8)
      .text(headerText);

    if (!mapState.standaloneCollapsed) {
      linksLayer.append('line')
        .attr('class', 'standalone-separator')
        .attr('x1', minX - padding)
        .attr('x2', maxX + padding)
        .attr('y1', mapState.standaloneSepY)
        .attr('y2', mapState.standaloneSepY);
    }
  }
}

function toggleStandaloneCollapse() {
  mapState.standaloneCollapsed = !mapState.standaloneCollapsed;
  localStorage.setItem('dbmoggin-standalone-collapsed', mapState.standaloneCollapsed ? 'true' : 'false');

  if (mapState.layout === 'flow') {
    calculateDagreLayout(mapState.nodes, mapState.links);
    mapState.nodes.forEach(function(n) {
      n.x = n.targetX !== undefined ? n.targetX : n.x;
      n.y = n.targetY !== undefined ? n.targetY : n.y;
    });
    mapRenderNodes(new Set());
    mapUpdatePositions();
    mapUpdateLinkPaths();
    mapUpdateStandaloneSeparator();
    minimapUpdate();
  }
}

function mapRenderLinks() {
  var linksLayer = mapState.zoomGroup.select('.links-layer');
  var linkSel = linksLayer.selectAll('.connection-line')
    .data(mapState.links, function(d) {
      var sid = typeof d.source === 'object' ? d.source.id : d.source;
      var tid = typeof d.target === 'object' ? d.target.id : d.target;
      return sid + '->' + tid + ':' + d.fromColumn;
    });

  linkSel.exit().transition().duration(300).style('opacity', 0).remove();

  linkSel.enter()
    .append('path')
    .attr('class', 'connection-line')
    .merge(linkSel);
}

// ---- Node click handling with focus mode ----
var _nodeClickTimer = null;

function _handleNodeSingleClick(d) {
  if (!mapState.focusedNodeId) {
    // Not in focus mode: enter focus on this table
    mapEnterFocus(d.id);
  } else if (d.id === mapState.focusedNodeId) {
    // Clicking focused table: toggle expand/collapse
    mapToggleExpand(d);
  } else {
    // Clicking a connected table in focus mode: walk focus
    mapWalkFocus(d.id);
  }
}

function mapRenderNodes(addedIds) {
  var nodesLayer = mapState.zoomGroup.select('.nodes-layer');

  var drag;
  if (mapState.layout === 'flow') {
    drag = d3.drag()
      .on('start', function(event, d) {
        d._dragStartX = d.x;
        d._dragStartY = d.y;
      })
      .on('drag', function(event, d) {
        d.x = event.x;
        d.y = event.y;
        d3.select(this).attr('transform', 'translate(' + d.x + ',' + d.y + ')');
        mapUpdateLinkPaths();
      })
      .on('end', function(event, d) {
        minimapUpdate();
      });
  } else {
    drag = d3.drag()
      .on('start', function(event, d) {
        if (!event.active && mapState.simulation) mapState.simulation.alphaTarget(0.1).restart();
        d.fx = d.x;
        d.fy = d.y;
      })
      .on('drag', function(event, d) {
        d.fx = event.x;
        d.fy = event.y;
      })
      .on('end', function(event, d) {
        if (!event.active && mapState.simulation) mapState.simulation.alphaTarget(0);
      });
  }

  var groups = nodesLayer.selectAll('.node-group')
    .data(mapState.nodes, function(d) { return d.id; });

  groups.exit().transition().duration(300).style('opacity', 0).remove();

  var enter = groups.enter()
    .append('g')
    .attr('class', function(d) {
      return 'node-group' + (addedIds && addedIds.has(d.id) ? ' node-enter' : '');
    })
    .call(drag)
    .on('click', function(event, d) {
      event.stopPropagation();
      // Debounce to distinguish from dblclick
      if (_nodeClickTimer) { clearTimeout(_nodeClickTimer); _nodeClickTimer = null; return; }
      var clickedNode = d;
      _nodeClickTimer = setTimeout(function() {
        _nodeClickTimer = null;
        _handleNodeSingleClick(clickedNode);
      }, 220);
    })
    .on('dblclick', function(event, d) {
      event.stopPropagation();
      event.preventDefault();
      if (_nodeClickTimer) { clearTimeout(_nodeClickTimer); _nodeClickTimer = null; }
      mapShowPeek(d);
    })
    .on('mouseenter', function(event, d) {
      mapState.hoveredNodeId = d.id;
      mapUpdateHighlights();
    })
    .on('mouseleave', function(event, d) {
      if (mapState.hoveredNodeId === d.id) {
        mapState.hoveredNodeId = null;
        mapUpdateHighlights();
      }
    });

  var merged = enter.merge(groups);

  // Rebuild each node's internals
  merged.each(function(d) {
    var g = d3.select(this);
    g.selectAll('*').remove();

    var w = getNodeWidth(d);
    var h = getNodeHeight(d);

    // Domain color
    var domColor = getDomainColor(d.name);

    // Background rect
    var rect = g.append('rect')
      .attr('class', 'node-rect')
      .attr('width', w)
      .attr('height', h)
      .attr('rx', 8)
      .attr('x', -w / 2)
      .attr('y', -h / 2);

    if (domColor) {
      rect.style('fill', domColor.bg)
          .style('stroke', domColor.border);
    }

    // Table name
    var titleMaxChars = Math.floor((w - 70) / 8);
    g.append('text')
      .attr('class', 'node-title')
      .attr('x', -w / 2 + 12)
      .attr('y', -h / 2 + 20)
      .text(truncateText(d.name, titleMaxChars));

    // Row count
    g.append('text')
      .attr('class', 'node-rows')
      .attr('x', w / 2 - 12)
      .attr('y', -h / 2 + 20)
      .attr('text-anchor', 'end')
      .text('~' + d.approxRows);

    // Subtitle
    var fks = 0;
    for (var i = 0; i < d.columns.length; i++) {
      if (d.columns[i].fk) fks++;
    }
    var subtitle = d.columns.length + ' cols';
    if (fks > 0) subtitle += ' \u00b7 ' + fks + ' FK' + (fks > 1 ? 's' : '');
    g.append('text')
      .attr('class', 'node-subtitle')
      .attr('x', -w / 2 + 12)
      .attr('y', -h / 2 + 38)
      .text(subtitle);

    // Expanded columns
    if (d.expanded) {
      var sepY = -h / 2 + 48;
      g.append('line')
        .attr('class', 'node-separator')
        .attr('x1', -w / 2)
        .attr('x2', w / 2)
        .attr('y1', sepY)
        .attr('y2', sepY);

      var padding = 12;
      var colNameX = -w / 2 + padding + 14;
      var colTypeX = -w / 2 + padding + 140;
      var colValueX = w / 2 - padding;

      var sample = mapState.sampleCache[d.id];
      var visCols = getVisibleColumns(d);
      var hiddenCount = getHiddenColCount(d);

      for (var ci = 0; ci < visCols.length; ci++) {
        var col = visCols[ci];
        var rowY = sepY + 8 + 16 + ci * 22;

        if (col.is_pk) {
          g.append('text')
            .attr('class', 'node-col-pk')
            .attr('x', -w / 2 + padding + 4)
            .attr('y', rowY)
            .text('\u25cf');
        } else if (col.fk) {
          g.append('text')
            .attr('class', 'node-col-fk')
            .attr('x', -w / 2 + padding + 4)
            .attr('y', rowY)
            .text('\u25cf');
        }

        g.append('text')
          .attr('class', 'node-col-name')
          .attr('x', colNameX)
          .attr('y', rowY)
          .text(truncateText(col.name, 18));

        var typeStr = shortenType(col.type);
        if (col.max_length) typeStr += '(' + col.max_length + ')';
        g.append('text')
          .attr('class', 'node-col-type')
          .attr('x', colTypeX)
          .attr('y', rowY)
          .text(truncateText(typeStr, 14));

        if (sample && sample[col.name] !== undefined) {
          var val = sample[col.name];
          var valStr = val === null ? 'null' : String(val);
          g.append('text')
            .attr('class', 'node-col-sample')
            .attr('x', colValueX)
            .attr('y', rowY)
            .attr('text-anchor', 'end')
            .text(truncateText(valStr, 10));
        }
      }

      // "+N more" indicator for keys-only mode
      if (hiddenCount > 0) {
        var moreY = sepY + 8 + 16 + visCols.length * 22;
        g.append('text')
          .attr('class', 'node-col-more')
          .attr('x', -w / 2 + padding + 14)
          .attr('y', moreY)
          .text('... +' + hiddenCount + ' more');
      }
    }
  });

  // Apply focus mode visibility
  if (mapState.focusedNodeId) {
    var visibleIds = mapGetConnectedNodeIds(mapState.focusedNodeId);
    merged.classed('focus-hidden', function(d) { return !visibleIds.has(d.id); });
  } else {
    merged.classed('focus-hidden', false);
  }

  // Apply standalone collapse visibility in flow layout
  if (mapState.layout === 'flow' && mapState.standaloneCollapsed) {
    merged.classed('focus-hidden', function(d) {
      if (mapState.focusedNodeId) {
        var visibleIds = mapGetConnectedNodeIds(mapState.focusedNodeId);
        return !visibleIds.has(d.id);
      }
      return mapState.standaloneNodeIds.has(d.id);
    });
  }

  // Apply search dimming
  if (mapState.mapSearchFilter) {
    mapApplySearchFilter();
  }

  // Re-apply drag
  merged.call(drag);
}

function mapTick() {
  mapUpdatePositions();
  mapUpdateLinkPaths();
  minimapUpdate();
}

function mapToggleExpand(d) {
  if (mapState.expandedNodes.has(d.id)) {
    mapState.expandedNodes.delete(d.id);
    d.expanded = false;
  } else {
    mapState.expandedNodes.add(d.id);
    d.expanded = true;
    if (!mapState.sampleCache[d.id]) {
      fetchMapSample(d.schema, d.name, d.id);
    }
  }

  if (mapState.layout === 'force' && mapState.simulation) {
    mapState.simulation.force('collision').radius(function(nd) { return getCollisionRadius(nd); });
    mapState.simulation.alpha(0.3).restart();
  }

  mapRenderNodes(new Set());

  if (mapState.layout === 'flow') {
    mapUpdatePositions();
    mapUpdateLinkPaths();
  }
  minimapUpdate();
}

async function fetchMapSample(schema, table, nodeId) {
  try {
    var resp = await fetch('/api/preview/' + encodeURIComponent(schema) + '/' + encodeURIComponent(table));
    if (!resp.ok) return;
    var data = await resp.json();
    if (data.rows && data.rows.length > 0) {
      var sample = {};
      data.columns.forEach(function(col) {
        sample[col] = data.rows[0][col];
      });
      mapState.sampleCache[nodeId] = sample;
      if (mapState.expandedNodes.has(nodeId)) {
        mapRenderNodes(new Set());
      }
    }
  } catch (e) { /* ignore */ }
}

function mapUpdateHighlights() {
  var hovered = mapState.hoveredNodeId;
  var nodesLayer = mapState.zoomGroup.select('.nodes-layer');
  var linksLayer = mapState.zoomGroup.select('.links-layer');

  if (!hovered) {
    nodesLayer.selectAll('.node-group').classed('dimmed', false);
    linksLayer.selectAll('.connection-line')
      .classed('highlighted-outgoing', false)
      .classed('highlighted-incoming', false)
      .classed('dimmed', false);
    return;
  }

  var connectedIds = new Set();
  connectedIds.add(hovered);
  mapState.links.forEach(function(l) {
    var sid = typeof l.source === 'object' ? l.source.id : l.source;
    var tid = typeof l.target === 'object' ? l.target.id : l.target;
    if (sid === hovered) connectedIds.add(tid);
    if (tid === hovered) connectedIds.add(sid);
  });

  nodesLayer.selectAll('.node-group')
    .classed('dimmed', function(d) { return !connectedIds.has(d.id); });

  linksLayer.selectAll('.connection-line')
    .each(function(l) {
      var el = d3.select(this);
      var sid = typeof l.source === 'object' ? l.source.id : l.source;
      var tid = typeof l.target === 'object' ? l.target.id : l.target;
      var isOutgoing = sid === hovered;
      var isIncoming = tid === hovered;
      el.classed('highlighted-outgoing', isOutgoing);
      el.classed('highlighted-incoming', isIncoming);
      el.classed('dimmed', !isOutgoing && !isIncoming);
    });
}

function mapShowPeek(d) {
  var popover = document.getElementById('map-peek-popover');
  var titleEl = document.getElementById('map-peek-title');
  var bodyEl = document.getElementById('map-peek-body');

  if (mapState.peekNodeId === d.id && popover.style.display !== 'none') {
    closeMapPeek();
    return;
  }

  mapState.peekNodeId = d.id;
  titleEl.textContent = d.name;
  bodyEl.innerHTML = '<div class="peek-loading">Loading data\u2026</div>';
  popover.style.display = 'block';

  positionMapPeek(d);

  fetch('/api/preview/' + encodeURIComponent(d.schema) + '/' + encodeURIComponent(d.name))
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (mapState.peekNodeId !== d.id) return;
      var html = '';
      if (!data.rows || data.rows.length === 0) {
        html = '<div class="peek-loading">No rows in this table.</div>';
      } else {
        html += '<div class="data-table-wrap"><table class="data-table"><thead><tr>';
        for (var i = 0; i < data.columns.length; i++) {
          html += '<th>' + escapeHtml(data.columns[i]) + '</th>';
        }
        html += '</tr></thead><tbody>';
        for (var r = 0; r < data.rows.length; r++) {
          html += '<tr>';
          for (var ci = 0; ci < data.columns.length; ci++) {
            html += '<td>' + formatValue(data.rows[r][data.columns[ci]]) + '</td>';
          }
          html += '</tr>';
        }
        html += '</tbody></table></div>';
        html += '<div class="peek-footer">Showing ' + data.row_count + ' rows</div>';
      }
      bodyEl.innerHTML = html;
    })
    .catch(function() {
      bodyEl.innerHTML = '<div class="peek-loading">Failed to load data.</div>';
    });
}

function positionMapPeek(d) {
  var svg = document.getElementById('schema-map');
  var rect = svg.getBoundingClientRect();
  var t = mapState.currentTransform;
  var screenX = t.applyX(d.x);
  var screenY = t.applyY(d.y);

  var popover = document.getElementById('map-peek-popover');
  var nw = getNodeWidth(d) * t.k;

  var left = rect.left + screenX + nw / 2 + 12;
  var top = rect.top + screenY - 20;

  if (left + 300 > window.innerWidth) {
    left = rect.left + screenX - nw / 2 - 312;
  }
  top = Math.max(60, Math.min(top, window.innerHeight - 350));

  popover.style.left = left + 'px';
  popover.style.top = top + 'px';
}

function closeMapPeek() {
  mapState.peekNodeId = null;
  var popover = document.getElementById('map-peek-popover');
  if (popover) popover.style.display = 'none';
}

function mapFitToView() {
  if (!mapState.nodes.length) return;

  var svg = document.getElementById('schema-map');
  var fullW = svg.clientWidth;
  var fullH = svg.clientHeight;

  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  mapState.nodes.forEach(function(n) {
    // Skip hidden nodes
    if (mapState.focusedNodeId) {
      var visibleIds = mapGetConnectedNodeIds(mapState.focusedNodeId);
      if (!visibleIds.has(n.id)) return;
    }
    if (mapState.layout === 'flow' && mapState.standaloneCollapsed && mapState.standaloneNodeIds.has(n.id)) return;

    var nw = getNodeWidth(n) / 2;
    var nh = getNodeHeight(n) / 2;
    if (n.x - nw < minX) minX = n.x - nw;
    if (n.y - nh < minY) minY = n.y - nh;
    if (n.x + nw > maxX) maxX = n.x + nw;
    if (n.y + nh > maxY) maxY = n.y + nh;
  });

  if (minX === Infinity) return;

  var bw = maxX - minX || 1;
  var bh = maxY - minY || 1;
  var cx = (minX + maxX) / 2;
  var cy = (minY + maxY) / 2;

  var scale = Math.min((fullW - 80) / bw, (fullH - 80) / bh, 1.5);
  var transform = d3.zoomIdentity
    .translate(fullW / 2, fullH / 2)
    .scale(scale)
    .translate(-cx, -cy);

  mapState.svgSel.transition().duration(500).call(mapState.zoomBehavior.transform, transform);
}

function mapZoomIn() {
  mapState.svgSel.transition().duration(200).call(mapState.zoomBehavior.scaleBy, 1.3);
}

function mapZoomOut() {
  mapState.svgSel.transition().duration(200).call(mapState.zoomBehavior.scaleBy, 0.7);
}

function updateZoomLevel() {
  var el = document.getElementById('map-zoom-level');
  if (el) el.textContent = Math.round(mapState.currentTransform.k * 100) + '%';
}

// ============================================================
// Feature 1: Focus Mode
// ============================================================

function mapGetConnectedNodeIds(nodeId) {
  var ids = new Set();
  ids.add(nodeId);
  mapState.links.forEach(function(l) {
    var sid = typeof l.source === 'object' ? l.source.id : l.source;
    var tid = typeof l.target === 'object' ? l.target.id : l.target;
    if (sid === nodeId) ids.add(tid);
    if (tid === nodeId) ids.add(sid);
  });
  return ids;
}

function mapEnterFocus(nodeId) {
  var node = mapState.nodeMap[nodeId];
  if (!node) return;

  mapState.focusedNodeId = nodeId;

  // Show focus bar
  var bar = document.getElementById('focus-bar');
  var nameEl = document.getElementById('focus-bar-name');
  nameEl.textContent = node.name;
  bar.style.display = 'flex';

  var visibleIds = mapGetConnectedNodeIds(nodeId);

  // Find parents and children
  var parents = [];
  var children = [];
  mapState.links.forEach(function(l) {
    var sid = typeof l.source === 'object' ? l.source.id : l.source;
    var tid = typeof l.target === 'object' ? l.target.id : l.target;
    // source has FK to target (source is child, target is parent)
    if (sid === nodeId && mapState.nodeMap[tid]) parents.push(mapState.nodeMap[tid]);
    if (tid === nodeId && mapState.nodeMap[sid]) children.push(mapState.nodeMap[sid]);
  });

  // Re-arrange positions: focused at center, parents above, children below
  var focusX = 0;
  var focusY = 0;

  node.x = focusX;
  node.y = focusY;
  if (node.fx !== undefined) { delete node.fx; delete node.fy; }

  var parentSpacing = 220;
  var startPX = -(parents.length - 1) * parentSpacing / 2;
  parents.forEach(function(p, i) {
    p.x = startPX + i * parentSpacing;
    p.y = -200;
    if (p.fx !== undefined) { delete p.fx; delete p.fy; }
  });

  var childSpacing = 220;
  var startCX = -(children.length - 1) * childSpacing / 2;
  children.forEach(function(c, i) {
    c.x = startCX + i * childSpacing;
    c.y = 200;
    if (c.fx !== undefined) { delete c.fx; delete c.fy; }
  });

  // Hide non-connected nodes
  var nodesLayer = mapState.zoomGroup.select('.nodes-layer');
  nodesLayer.selectAll('.node-group')
    .classed('focus-hidden', function(d) { return !visibleIds.has(d.id); });

  // Hide non-connected links
  var linksLayer = mapState.zoomGroup.select('.links-layer');
  linksLayer.selectAll('.connection-line')
    .classed('focus-hidden', function(l) {
      var sid = typeof l.source === 'object' ? l.source.id : l.source;
      var tid = typeof l.target === 'object' ? l.target.id : l.target;
      return !visibleIds.has(sid) || !visibleIds.has(tid);
    });

  // Hide standalone separator
  linksLayer.selectAll('.standalone-separator').style('display', 'none');
  linksLayer.selectAll('.standalone-header-group').style('display', 'none');

  // Stop simulation in force mode during focus
  if (mapState.simulation) {
    mapState.simulation.stop();
  }

  mapUpdatePositions();
  mapUpdateLinkPaths();

  setTimeout(function() { mapFitToView(); }, 50);
  minimapUpdate();
}

function mapWalkFocus(nodeId) {
  mapEnterFocus(nodeId);
}

function mapExitFocus() {
  mapState.focusedNodeId = null;

  // Hide focus bar
  document.getElementById('focus-bar').style.display = 'none';

  // Show all nodes and links
  var nodesLayer = mapState.zoomGroup.select('.nodes-layer');
  nodesLayer.selectAll('.node-group').classed('focus-hidden', false);

  var linksLayer = mapState.zoomGroup.select('.links-layer');
  linksLayer.selectAll('.connection-line').classed('focus-hidden', false);
  linksLayer.selectAll('.standalone-separator').style('display', null);
  linksLayer.selectAll('.standalone-header-group').style('display', null);

  // Re-apply standalone collapse
  if (mapState.layout === 'flow' && mapState.standaloneCollapsed) {
    nodesLayer.selectAll('.node-group')
      .classed('focus-hidden', function(d) { return mapState.standaloneNodeIds.has(d.id); });
  }

  // Re-apply current layout
  if (mapState.layout === 'flow') {
    calculateDagreLayout(mapState.nodes, mapState.links);
    mapState.nodes.forEach(function(n) {
      n.x = n.targetX !== undefined ? n.targetX : n.x;
      n.y = n.targetY !== undefined ? n.targetY : n.y;
    });
    mapUpdatePositions();
    mapUpdateLinkPaths();
    mapUpdateStandaloneSeparator();
  } else {
    // Restart force simulation
    if (mapState.simulation) {
      mapState.simulation.alpha(0.3).restart();
    } else {
      var svg = document.getElementById('schema-map');
      var w = svg.clientWidth;
      var h = svg.clientHeight;
      mapState.simulation = d3.forceSimulation(mapState.nodes)
        .force('link', d3.forceLink(mapState.links).id(function(d) { return d.id; }).distance(200))
        .force('charge', d3.forceManyBody().strength(-400))
        .force('center', d3.forceCenter(w / 2, h / 2))
        .force('collision', d3.forceCollide().radius(function(d) { return getCollisionRadius(d); }))
        .force('x', d3.forceX(w / 2).strength(0.05))
        .force('y', d3.forceY(h / 2).strength(0.05))
        .alphaDecay(0.02)
        .on('tick', mapTick);
    }
  }

  setTimeout(function() { mapFitToView(); }, 100);
  minimapUpdate();
}

// ============================================================
// Feature 2: Search-to-Navigate on Map
// ============================================================

function mapFilterSearch() {
  var input = document.getElementById('map-search-input');
  mapState.mapSearchFilter = input.value.toLowerCase();
  mapApplySearchFilter();
}

function mapApplySearchFilter() {
  var filter = mapState.mapSearchFilter;
  var nodesLayer = mapState.zoomGroup.select('.nodes-layer');
  var linksLayer = mapState.zoomGroup.select('.links-layer');

  if (!filter) {
    nodesLayer.selectAll('.node-group').classed('search-dimmed', false);
    linksLayer.selectAll('.connection-line').classed('search-dimmed', false);
    return;
  }

  var matchingIds = new Set();
  mapState.nodes.forEach(function(n) {
    if (n.name.toLowerCase().indexOf(filter) !== -1) {
      matchingIds.add(n.id);
    }
  });

  nodesLayer.selectAll('.node-group')
    .classed('search-dimmed', function(d) { return !matchingIds.has(d.id); });

  linksLayer.selectAll('.connection-line')
    .classed('search-dimmed', function(l) {
      var sid = typeof l.source === 'object' ? l.source.id : l.source;
      var tid = typeof l.target === 'object' ? l.target.id : l.target;
      return !matchingIds.has(sid) && !matchingIds.has(tid);
    });
}

function mapSearchNavigate() {
  var filter = mapState.mapSearchFilter;
  if (!filter) return;

  // Find matching nodes
  var matches = mapState.nodes.filter(function(n) {
    return n.name.toLowerCase().indexOf(filter) !== -1;
  });
  if (matches.length === 0) return;

  // Navigate to first match
  var target = matches[0];

  // Clear search
  mapState.mapSearchFilter = '';
  document.getElementById('map-search-input').value = '';
  document.getElementById('map-search-input').blur();
  mapApplySearchFilter();

  // Zoom to target
  mapZoomToNode(target);

  // Flash highlight
  var nodesLayer = mapState.zoomGroup.select('.nodes-layer');
  nodesLayer.selectAll('.node-group')
    .filter(function(d) { return d.id === target.id; })
    .classed('node-focus-flash', true);
  setTimeout(function() {
    nodesLayer.selectAll('.node-group').classed('node-focus-flash', false);
  }, 600);
}

function mapZoomToNode(node) {
  var svg = document.getElementById('schema-map');
  var fullW = svg.clientWidth;
  var fullH = svg.clientHeight;
  var scale = Math.max(mapState.currentTransform.k, 0.8);

  var transform = d3.zoomIdentity
    .translate(fullW / 2, fullH / 2)
    .scale(scale)
    .translate(-node.x, -node.y);

  mapState.svgSel.transition().duration(400).call(mapState.zoomBehavior.transform, transform);
}

// ============================================================
// Feature 4: Minimap
// ============================================================

function minimapUpdate() {
  if (!mapState.minimapVisible || !mapState.nodes.length) return;

  var mmSvg = d3.select('#minimap-svg');
  mmSvg.selectAll('*').remove();

  var mmW = 180;
  var mmH = 100;
  var pad = 6;

  // Determine which nodes to show
  var visibleNodes = mapState.nodes;
  if (mapState.focusedNodeId) {
    var focusIds = mapGetConnectedNodeIds(mapState.focusedNodeId);
    visibleNodes = mapState.nodes.filter(function(n) { return focusIds.has(n.id); });
  } else if (mapState.layout === 'flow' && mapState.standaloneCollapsed) {
    visibleNodes = mapState.nodes.filter(function(n) { return !mapState.standaloneNodeIds.has(n.id); });
  }

  if (!visibleNodes.length) return;

  // Bounding box of nodes
  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  visibleNodes.forEach(function(n) {
    var nw = getNodeWidth(n) / 2;
    var nh = getNodeHeight(n) / 2;
    if (n.x - nw < minX) minX = n.x - nw;
    if (n.y - nh < minY) minY = n.y - nh;
    if (n.x + nw > maxX) maxX = n.x + nw;
    if (n.y + nh > maxY) maxY = n.y + nh;
  });

  var bw = maxX - minX || 1;
  var bh = maxY - minY || 1;
  var scale = Math.min((mmW - pad * 2) / bw, (mmH - pad * 2) / bh);

  var offsetX = (mmW - bw * scale) / 2;
  var offsetY = (mmH - bh * scale) / 2;

  // Draw node rectangles
  visibleNodes.forEach(function(n) {
    var nw = getNodeWidth(n);
    var nh = getNodeHeight(n);
    var x = (n.x - nw / 2 - minX) * scale + offsetX;
    var y = (n.y - nh / 2 - minY) * scale + offsetY;
    var w = nw * scale;
    var h = nh * scale;

    var domColor = getDomainColor(n.name);
    var rect = mmSvg.append('rect')
      .attr('class', 'minimap-node')
      .attr('x', x)
      .attr('y', y)
      .attr('width', Math.max(w, 2))
      .attr('height', Math.max(h, 1.5))
      .attr('rx', 1);

    if (domColor) {
      rect.style('fill', domColor.border);
    }
  });

  // Draw viewport rectangle
  var svg = document.getElementById('schema-map');
  var svgW = svg.clientWidth;
  var svgH = svg.clientHeight;
  var t = mapState.currentTransform;

  // Visible area in graph coordinates
  var viewLeft = -t.x / t.k;
  var viewTop = -t.y / t.k;
  var viewWidth = svgW / t.k;
  var viewHeight = svgH / t.k;

  // Convert to minimap coordinates
  var vpX = (viewLeft - minX) * scale + offsetX;
  var vpY = (viewTop - minY) * scale + offsetY;
  var vpW = viewWidth * scale;
  var vpH = viewHeight * scale;

  mmSvg.append('rect')
    .attr('class', 'minimap-viewport')
    .attr('x', vpX)
    .attr('y', vpY)
    .attr('width', vpW)
    .attr('height', vpH);

  // Store minimap params for click handling
  mapState._minimapParams = {
    minX: minX, minY: minY, scale: scale,
    offsetX: offsetX, offsetY: offsetY,
  };
}

function toggleMinimap() {
  mapState.minimapVisible = !mapState.minimapVisible;
  localStorage.setItem('dbmoggin-minimap', mapState.minimapVisible ? 'true' : 'false');
  var mm = document.getElementById('minimap');
  mm.classList.toggle('hidden', !mapState.minimapVisible);
  if (mapState.minimapVisible) minimapUpdate();
}

// Minimap click handler
document.addEventListener('click', function(e) {
  var mm = document.getElementById('minimap');
  if (!mm || !mm.contains(e.target)) return;
  if (!mapState._minimapParams) return;

  var rect = mm.getBoundingClientRect();
  var clickX = e.clientX - rect.left;
  var clickY = e.clientY - rect.top;

  var p = mapState._minimapParams;
  var graphX = (clickX - p.offsetX) / p.scale + p.minX;
  var graphY = (clickY - p.offsetY) / p.scale + p.minY;

  var svg = document.getElementById('schema-map');
  var svgW = svg.clientWidth;
  var svgH = svg.clientHeight;
  var currentScale = mapState.currentTransform.k;

  var transform = d3.zoomIdentity
    .translate(svgW / 2 - graphX * currentScale, svgH / 2 - graphY * currentScale)
    .scale(currentScale);

  mapState.svgSel.transition().duration(300).call(mapState.zoomBehavior.transform, transform);
});

// ---- Connection form logic ----

var activeConnTab = 'string';

function switchConnTab(tab) {
  activeConnTab = tab;
  document.getElementById('tab-string').classList.toggle('active', tab === 'string');
  document.getElementById('tab-creds').classList.toggle('active', tab === 'creds');
  document.getElementById('panel-string').style.display = tab === 'string' ? '' : 'none';
  document.getElementById('panel-creds').style.display = tab === 'creds' ? '' : 'none';
  hideConnError();
}

function hideConnError() {
  var el = document.getElementById('conn-error');
  if (el) el.style.display = 'none';
}

function showConnError(msg) {
  var el = document.getElementById('conn-error');
  if (el) {
    el.textContent = msg;
    el.style.display = '';
  }
}

async function doConnect() {
  var btn = document.getElementById('connect-btn');
  hideConnError();

  var payload;
  if (activeConnTab === 'string') {
    var connStr = document.getElementById('conn-string').value.trim();
    if (!connStr) {
      showConnError('Please enter a connection string.');
      return;
    }
    payload = { connection_string: connStr };
  } else {
    var host = document.getElementById('conn-host').value.trim() || 'localhost';
    var port = document.getElementById('conn-port').value.trim() || '5432';
    var database = document.getElementById('conn-database').value.trim();
    var user = document.getElementById('conn-user').value.trim() || 'postgres';
    var password = document.getElementById('conn-password').value;
    if (!database) {
      showConnError('Please enter a database name.');
      return;
    }
    payload = { host: host, port: parseInt(port, 10), database: database, user: user, password: password };
  }

  btn.disabled = true;
  btn.textContent = 'Connecting\u2026';

  try {
    var resp = await fetch('/api/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    var result = await resp.json();

    if (result.success) {
      state.schema = null;
      updateConnInfo(result);
      showApp();
      loadSchema(false);
    } else {
      showConnError(result.error || 'Connection failed.');
    }
  } catch (err) {
    showConnError('Could not reach the server. Is dbmoggin running?');
  }

  btn.disabled = false;
  btn.textContent = 'Connect';
}

async function doDisconnect() {
  try {
    await fetch('/api/disconnect', { method: 'POST' });
  } catch (e) {
    // ignore
  }
  state.schema = null;
  showConnectionPage();
}

function updateConnInfo(info) {
  var el = document.getElementById('conn-info');
  if (!el) return;
  var db = info.database || '';
  var host = info.host || '';
  el.textContent = db + '@' + host;
}

// ---- Page state management ----

function showApp() {
  document.getElementById('connection-page').style.display = 'none';
  document.getElementById('app-header').style.display = '';
  switchView(state.activeView);
}

function showConnectionPage() {
  document.getElementById('connection-page').style.display = '';
  document.getElementById('app-header').style.display = 'none';
  document.querySelector('.main').style.display = 'none';
  document.getElementById('map-container').style.display = 'none';
  closeMapPeek();
  mapState.initialized = false;
  mapState.nodes = [];
  mapState.links = [];
  mapState.focusedNodeId = null;
  if (mapState.simulation) {
    mapState.simulation.stop();
    mapState.simulation = null;
  }
  var zg = document.querySelector('.zoom-group');
  if (zg) zg.innerHTML = '';
}

// ---- Enter key submits connection form ----
document.addEventListener('keydown', function(e) {
  if (e.key === 'Enter' && document.getElementById('connection-page').style.display !== 'none') {
    var active = document.activeElement;
    if (active && active.classList.contains('form-input')) {
      e.preventDefault();
      doConnect();
    }
  }
});

// Clear error when user edits fields
document.addEventListener('input', function(e) {
  if (e.target && e.target.classList.contains('form-input') &&
      e.target.closest('.connection-form')) {
    hideConnError();
  }
});

// ---- Boot ----
async function init() {
  try {
    var resp = await fetch('/api/connection-status');
    var status = await resp.json();
    if (status.connected) {
      updateConnInfo(status);
      showApp();
      loadSchema(false);
    } else {
      showConnectionPage();
    }
  } catch (e) {
    showConnectionPage();
  }
  connectWebSocket();
}

init();
