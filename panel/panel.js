/**
 * Panel de empresa P2L — versión estática para GitHub Pages.
 * Misma UI que el panel de refactorii, pero autentica con companyId + companyKey
 * contra /public/portal/* en lugar de Google.
 */
(function () {
  'use strict';

  var API = 'https://www.refactorii.com/p2l-tenant/api/p2l-techguard-whatsapp-bot';
  var TOKEN_PREFIX = 'tg_portal_token_';
  var SOCKET_ORIGIN = 'https://www.refactorii.com';
  var SOCKET_PATH = '/p2l-tenant/socket.io';
  var CHAT_LIVE_MS = 3 * 60 * 1000;

  var state = {
    companyId: '',
    token: '',
    company: null,
    connection: null,
    busy: false,
    conversations: [],
    selectedWaFrom: '',
    chatSocketOk: false,
    chatStickToBottom: true,
    flashingWaFrom: '',
    panelPane: 'home',
    filter: 'all',
    ledger: null,
    ledgerYear: 0,
    ledgerMonth: '',
    ledgerForm: '',
    ledgerVoid: ''
  };
  var chatPollTimer = null;
  var chatFlashTimer = null;
  var chatLiveTimer = null;
  var aiUsageTimer = null;
  var aiUsageFetchTimer = null;
  var chatSocket = null;

  /* ── utilidades ──────────────────────────────────────────────────────── */

  function $(sel) {
    return document.querySelector(sel);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatWhen(d) {
    try {
      return new Date(d).toLocaleString('es-CO');
    } catch (_) {
      return String(d || '');
    }
  }

  function formatTokens(n) {
    return Math.max(0, Number(n) || 0).toLocaleString('es-CO');
  }

  function formatUsd(n) {
    var v = Math.max(0, Number(n) || 0);
    if (v === 0) return '$0.00';
    return v >= 0.01 ? '$' + v.toFixed(2) : '$' + v.toFixed(6);
  }

  function formatWhenShort(d) {
    if (!d) return '';
    try {
      var dt = new Date(d);
      var now = new Date();
      if (dt.toDateString() === now.toDateString()) {
        return dt.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
      }
      return dt.toLocaleDateString('es-CO', { day: '2-digit', month: 'short' });
    } catch (_) {
      return String(d);
    }
  }

  function stopChatLive() {
    if (analyticsTimer) {
      clearInterval(analyticsTimer);
      analyticsTimer = null;
    }
    if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
    if (chatLiveTimer) {
      clearInterval(chatLiveTimer);
      chatLiveTimer = null;
    }
    if (aiUsageTimer) {
      clearInterval(aiUsageTimer);
      aiUsageTimer = null;
    }
    if (aiUsageFetchTimer) {
      clearTimeout(aiUsageFetchTimer);
      aiUsageFetchTimer = null;
    }
    if (chatFlashTimer) {
      clearTimeout(chatFlashTimer);
      chatFlashTimer = null;
    }
    if (chatSocket) {
      try {
        chatSocket.disconnect();
      } catch (_) {}
      chatSocket = null;
    }
    state.chatSocketOk = false;
    state.flashingWaFrom = '';
  }

  function isThreadLive(t) {
    if (!t || !t.lastMessageAt) return false;
    var at = new Date(t.lastMessageAt).getTime();
    if (!isFinite(at)) return false;
    return Date.now() - at < CHAT_LIVE_MS;
  }

  function updateLiveClassesOnly() {
    var list = $('#tg-chat-list');
    if (!list) return;
    list.querySelectorAll('[data-wa]').forEach(function (btn) {
      var wa = btn.getAttribute('data-wa') || '';
      var t = state.conversations.find(function (row) {
        return row.waFrom === wa;
      });
      var live = isThreadLive(t);
      btn.classList.toggle('tg-chats__item--live', live);
      btn.classList.toggle('tg-chats__item--live-hit', live && wa === state.flashingWaFrom);
      btn.classList.toggle('tg-chats__item--flash', wa === state.flashingWaFrom);
    });
  }

  function flashThread(waFrom) {
    state.flashingWaFrom = String(waFrom || '');
    updateLiveClassesOnly();
    if (chatFlashTimer) clearTimeout(chatFlashTimer);
    chatFlashTimer = setTimeout(function () {
      state.flashingWaFrom = '';
      updateLiveClassesOnly();
    }, 1600);
  }

  function setLiveBadge() {
    var elLive = $('#tg-chat-live');
    if (!elLive) return;
    elLive.textContent = state.chatSocketOk ? '● En vivo' : '○ Actualiza cada 3 segundos';
    elLive.className = 'tg-chats__live' + (state.chatSocketOk ? ' tg-chats__live--on' : '');
  }

  function isChatNearBottom() {
    var box = $('#tg-chat-msgs');
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 56;
  }

  function scrollChatToEnd() {
    var box = $('#tg-chat-msgs');
    if (box) box.scrollTop = box.scrollHeight;
  }

  function bindChatScroll() {
    var box = $('#tg-chat-msgs');
    if (!box || box.getAttribute('data-tg-scroll') === '1') return;
    box.setAttribute('data-tg-scroll', '1');
    box.addEventListener('scroll', function () {
      state.chatStickToBottom = isChatNearBottom();
    });
  }

  function renderChatPane(opts) {
    opts = opts || {};
    var forceBottom = opts.forceBottom === true;
    var stick = forceBottom || state.chatStickToBottom !== false;
    var prevBox = $('#tg-chat-msgs');
    var prevTop = prevBox ? prevBox.scrollTop : 0;
    var list = $('#tg-chat-list');
    var thread = $('#tg-chat-thread');
    var count = $('#tg-chat-count');
    if (!list || !thread) return;
    if (count) {
      count.textContent =
        state.conversations.length +
        ' hilo' +
        (state.conversations.length === 1 ? '' : 's');
    }
    setLiveBadge();

    if (!state.conversations.length) {
      list.innerHTML = '<p class="tg-chats__empty">Esperando mensajes de usuarios…</p>';
      thread.innerHTML =
        '<p class="tg-chats__empty">Elige un hilo o espera el primer mensaje.</p>';
      return;
    }

    var selected = state.selectedWaFrom;
    if (!selected || !state.conversations.some(function (t) { return t.waFrom === selected; })) {
      selected = state.conversations[0].waFrom;
      state.selectedWaFrom = selected;
      stick = true;
    }

    list.innerHTML = state.conversations
      .map(function (t) {
        var active = t.waFrom === selected ? ' tg-chats__item--active' : '';
        var live = isThreadLive(t) ? ' tg-chats__item--live' : '';
        var hit =
          t.waFrom === state.flashingWaFrom
            ? ' tg-chats__item--flash tg-chats__item--live-hit'
            : '';
        return (
          '<button type="button" class="tg-chats__item' +
          active +
          live +
          hit +
          '" data-wa="' +
          esc(t.waFrom) +
          '">' +
          '<span class="tg-chats__phone">' +
          esc(t.label || ('+' + t.waFrom)) +
          '</span>' +
          '<span class="tg-chats__time">' +
          esc(formatWhenShort(t.lastMessageAt)) +
          '</span>' +
          '<span class="tg-chats__preview">' +
          esc(t.preview || '—') +
          '</span></button>'
        );
      })
      .join('');

    list.querySelectorAll('[data-wa]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.selectedWaFrom = btn.getAttribute('data-wa') || '';
        state.chatStickToBottom = true;
        renderChatPane({ forceBottom: true });
      });
    });

    var active = state.conversations.find(function (t) {
      return t.waFrom === selected;
    });
    if (!active) {
      thread.innerHTML = '<p class="tg-chats__empty">Sin hilo seleccionado.</p>';
      return;
    }
    var msgs = (active.messages || [])
      .map(function (m) {
        var cls =
          m.role === 'user' ? 'tg-chats__bubble--user' : 'tg-chats__bubble--bot';
        return (
          '<div class="tg-chats__bubble ' +
          cls +
          '">' +
          '<span class="tg-chats__bubble-role">' +
          (m.role === 'user' ? 'Usuario' : 'Bot') +
          '</span>' +
          '<p>' +
          esc(m.content) +
          '</p>' +
          (m.at ? '<time>' + esc(formatWhen(m.at)) + '</time>' : '') +
          '</div>'
        );
      })
      .join('');
    thread.innerHTML =
      '<header class="tg-chats__thread-head"><strong>' +
      esc(active.label || ('+' + active.waFrom)) +
      '</strong><span class="tg-muted">' +
      esc(String(active.messageCount || 0)) +
      ' msgs</span></header>' +
      '<div class="tg-chats__msgs" id="tg-chat-msgs">' +
      (msgs || '<p class="tg-chats__empty">Sin mensajes aún.</p>') +
      '</div>';
    bindChatScroll();
    var box = $('#tg-chat-msgs');
    if (!box) return;
    if (stick) {
      box.scrollTop = box.scrollHeight;
      state.chatStickToBottom = true;
    } else {
      box.scrollTop = prevTop;
    }
  }

  function conversationsSig(rows) {
    return (rows || [])
      .map(function (t) {
        return t.waFrom + ':' + (t.lastMessageAt || '') + ':' + (t.messageCount || 0);
      })
      .join('|');
  }

  function applyConversations(rows, flashFirst) {
    var prev = conversationsSig(state.conversations);
    var next = conversationsSig(rows);
    if (prev === next) {
      setLiveBadge();
      updateLiveClassesOnly();
      var count = $('#tg-chat-count');
      if (count) {
        count.textContent =
          state.conversations.length +
          ' hilo' +
          (state.conversations.length === 1 ? '' : 's');
      }
      return;
    }
    var prevByFrom = {};
    state.conversations.forEach(function (t) {
      prevByFrom[t.waFrom] = t.lastMessageAt || '';
    });
    var changedFrom = [];
    (rows || []).forEach(function (row) {
      var prevAt = prevByFrom[row.waFrom];
      if (prevAt === undefined || prevAt !== (row.lastMessageAt || '')) {
        changedFrom.push(row.waFrom);
      }
    });
    state.chatStickToBottom = isChatNearBottom();
    state.conversations = rows || [];
    renderChatPane({ forceBottom: state.chatStickToBottom });
    if (flashFirst && changedFrom[0]) flashThread(changedFrom[0]);
    else if (flashFirst && state.conversations[0]) flashThread(state.conversations[0].waFrom);
    scheduleAiUsageRefresh();
  }

  function listButtonFor(waFrom) {
    return document.querySelector('#tg-chat-list [data-wa="' + waFrom + '"]');
  }

  function upsertConversation(thread) {
    if (!thread || !thread.waFrom) return;
    var stick = isChatNearBottom();
    var idx = state.conversations.findIndex(function (t) {
      return t.waFrom === thread.waFrom;
    });
    var prev = idx >= 0 ? state.conversations[idx] : null;
    var changed =
      !prev ||
      prev.lastMessageAt !== thread.lastMessageAt ||
      prev.messageCount !== thread.messageCount;
    if (idx >= 0) state.conversations[idx] = thread;
    else state.conversations.unshift(thread);
    state.conversations.sort(function (a, b) {
      return String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || ''));
    });
    if (!state.selectedWaFrom) state.selectedWaFrom = thread.waFrom;
    state.chatStickToBottom = stick;
    renderChatPane({ forceBottom: stick });
    if (changed) flashThread(thread.waFrom);
  }

  function pollConversations() {
    if (!state.token) return;
    api('/public/portal/conversations?limit=40')
      .then(function (out) {
        applyConversations(out.conversations || [], true);
      })
      .catch(function () {});
  }

  function loadSocketIo(cb) {
    if (typeof io === 'function') return cb(null);
    var s = document.createElement('script');
    s.src = 'https://cdn.socket.io/4.7.5/socket.io.min.js';
    s.onload = function () {
      cb(null);
    };
    s.onerror = function () {
      cb(new Error('socket.io cdn'));
    };
    document.head.appendChild(s);
  }

  function connectChatSocket() {
    loadSocketIo(function (err) {
      if (err || typeof io !== 'function' || !state.token) return;
      if (chatSocket) {
        try {
          chatSocket.disconnect();
        } catch (_) {}
        chatSocket = null;
      }
      chatSocket = io(SOCKET_ORIGIN, {
        path: SOCKET_PATH,
        transports: ['websocket', 'polling'],
        reconnection: true,
        auth: {
          userId: 'tg-portal-' + state.companyId,
          profile: 'techguard-wa-portal'
        }
      });
      chatSocket.on('connect', function () {
        chatSocket.emit(
          'techguard-wa-chat:subscribe',
          { portalToken: state.token },
          function (ack) {
            state.chatSocketOk = !!(ack && ack.ok);
            setLiveBadge();
            flushP2lSupport();
          }
        );
      });
      chatSocket.on('techguard-wa-chat:thread', function (payload) {
        if (payload && payload.thread) upsertConversation(payload.thread);
        scheduleAiUsageRefresh();
      });
      chatSocket.on('disconnect', function () {
        state.chatSocketOk = false;
        setLiveBadge();
      });
      chatSocket.on('connect_error', function () {
        state.chatSocketOk = false;
        setLiveBadge();
      });
      chatSocket.off('chatMessage', onP2lSupportMessage);
      chatSocket.on('chatMessage', onP2lSupportMessage);
    });
  }

  function aiUsageSignature(u) {
    if (!u) return '';
    var last = u.lastCall || {};
    var month = u.month || {};
    return [
      u.requests,
      u.promptTokens,
      u.completionTokens,
      u.totalTokens,
      u.fallbacks,
      u.errors,
      last.at || '',
      last.source || '',
      month.requests,
      month.totalTokens,
      u.groqEnabled ? 1 : 0
    ].join('|');
  }

  /** El consumo vive en la empresa y la sesión solo se carga al entrar. */
  function patchAiUsage(u) {
    if (!u || !state.company) return;
    if (aiUsageSignature(state.company.aiUsage) === aiUsageSignature(u)) return;
    state.company.aiUsage = u;
    var host = document.querySelector('.tg-board__ai');
    if (!host) return;
    var wrap = document.createElement('div');
    wrap.innerHTML = aiUsageHtml(u);
    if (wrap.firstElementChild) host.replaceWith(wrap.firstElementChild);
  }

  function pollAiUsage() {
    if (!state.token || !state.company) return;
    api('/public/portal/session')
      .then(function (out) {
        if (out && out.company && out.company.aiUsage) patchAiUsage(out.company.aiUsage);
        if (out && out.company) patchGeoUsage(out.company);
      })
      .catch(function () {});
  }

  function scheduleAiUsageRefresh() {
    if (aiUsageFetchTimer) clearTimeout(aiUsageFetchTimer);
    aiUsageFetchTimer = setTimeout(pollAiUsage, 1200);
  }

  function startChatLive() {
    stopChatLive();
    pollConversations();
    pollAiUsage();
    connectChatSocket();
    chatPollTimer = setInterval(pollConversations, 3000);
    chatLiveTimer = setInterval(updateLiveClassesOnly, 8000);
    aiUsageTimer = setInterval(pollAiUsage, 8000);
    if (analyticsAllowed()) {
      pollAnalytics();
      analyticsTimer = setInterval(pollAnalytics, 5000);
    }
  }

  /* ——— Analytics en tiempo real (habilidad del plan, desde Growth; con Asistencia en línea) ———
   * Mismo monitoreo de sabelotodo-clases, por empresa: el botón p2l-wa.js de la landing reporta
   * visitas y presencia; aquí se ven en vivo junto a usuarios y conversaciones.
   */
  var analyticsTimer = null;

  function analyticsAllowed() {
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    return isEnterprise() || !!(caps && caps.analytics === true);
  }

  function analyticsSectionHtml() {
    var c = state.company || {};
    var url = c.monitorUrlEffective || c.monitorUrl || c.landingUrl || '';
    if (!analyticsAllowed()) {
      return (
        '<section class="tg-panel tg-board__live tg-live tg-live--locked">' +
        '<div class="tg-panel__head"><h3>Visitas en vivo</h3><span class="tg-chip tg-chip--off">No incluido</span></div>' +
        '<p class="tg-ctx__lead">Mira quién entra a tu landing, en vivo: en línea, visitas de hoy, de dónde llegan y qué páginas ven.</p>' +
        '<p class="tg-live__hint">Disponible desde el plan <strong>Growth</strong>, junto con la Asistencia en línea.</p>' +
        '</section>'
      );
    }
    return (
      '<section class="tg-panel tg-board__live tg-live">' +
      '<div class="tg-panel__head"><div><h3>Visitas en vivo</h3>' +
      '<p class="tg-ctx__lead">Visitas en tus páginas con p2l-wa.js, separadas por sitio (cada área tiene su panel).</p></div>' +
      '<span class="tg-chats__status"><span class="tg-chats__live" id="tg-live-dot">○ Conectando</span>' +
      '<button type="button" class="tg-btn ghost sm" data-open="analytics">Cambiar página</button></span></div>' +
      '<div class="tg-live__tabs" id="tg-live-tabs" role="tablist" aria-label="Sitios">' + liveTabsHtml() + '</div>' +
      (url
        ? '<p class="tg-live__url">Monitoreando: <a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url.replace(/^https?:\/\//, '')) + '</a></p>'
        : '<p class="tg-live__url">Sin URL de monitoreo: cuenta cualquier página con tu botón de WhatsApp.</p>') +
      '<label class="tg-live__advisor">Tu nombre como asesor (guía en pantalla)' +
      '<input id="tg-live-advisor" maxlength="40" placeholder="p. ej. Laura" value="' + esc(advisorName()) + '" /></label>' +
      '<div id="tg-live-body"><p class="tg-chats__empty">Cargando visitas…</p></div>' +
      '</section>'
    );
  }

  /* ——— Un panel por sitio: cada área de la empresa (skill) es un sitio — p. ej. «Onboarding» (refactorii.com) y
   * «Semantic IDE». El cluster filtra por ?area= ; «Todos» suma todo. ——— */
  var LIVE_AREA_KEY = 'p2l_panel_live_area';
  var liveArea = '';
  try { liveArea = localStorage.getItem(LIVE_AREA_KEY) || ''; } catch (_) { liveArea = ''; }
  var liveAreaCounts = {};
  function liveAreaList() {
    var c = state.company || {};
    var out = [];
    var seen = {};
    (Array.isArray(c.areas) ? c.areas : []).forEach(function (a) {
      if (!a || !a.key || a.active === false || seen[a.key]) return;
      seen[a.key] = true;
      out.push({ key: a.key, label: a.label || a.key });
    });
    Object.keys(liveAreaCounts).forEach(function (k) {
      if (k && !seen[k]) { seen[k] = true; out.push({ key: k, label: k }); }
    });
    return out;
  }
  function liveAreaLabel(key) {
    var hit = liveAreaList().filter(function (a) { return a.key === key; })[0];
    return hit ? hit.label : key;
  }
  function liveTabsHtml() {
    var areas = liveAreaList();
    if (!areas.length) return '';
    if (liveArea && !areas.some(function (a) { return a.key === liveArea; })) liveArea = '';
    var tab = function (key, label) {
      var n = key ? liveAreaCounts[key] : null;
      return '<button type="button" role="tab" class="tg-live__tab' + (liveArea === key ? ' is-on' : '') + '" data-live-area="' + esc(key) + '"' +
        ' aria-selected="' + (liveArea === key) + '">' + esc(label) + (n != null ? ' <b>' + n + '</b>' : '') + '</button>';
    };
    return tab('', 'Todos los sitios') + areas.map(function (a) { return tab(a.key, a.label); }).join('');
  }
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-live-area]') : null;
    if (!btn) return;
    liveArea = btn.getAttribute('data-live-area') || '';
    try { localStorage.setItem(LIVE_AREA_KEY, liveArea); } catch (_) {}
    var tabs = document.getElementById('tg-live-tabs');
    if (tabs) tabs.innerHTML = liveTabsHtml();
    var body = document.getElementById('tg-live-body');
    if (body) body.innerHTML = '<p class="tg-chats__empty">Cargando visitas…</p>';
    liveLastSig = '';
    pollAnalytics();
  });

  function liveAgo(iso) {
    var s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (s < 60) return 'hace ' + s + ' s';
    var m = Math.round(s / 60);
    if (m < 60) return 'hace ' + m + ' min';
    var h = Math.round(m / 60);
    if (h < 24) return 'hace ' + h + ' h';
    return 'hace ' + Math.round(h / 24) + ' d';
  }

  var LIVE_STATE = { online: 'En línea', idle: 'Inactivo', left: 'Salió', offline: 'Fuera' };
  var LIVE_SOURCE = { directo: '🔗 Directo', buscador: '🔎 Buscador', redes: '📣 Redes', whatsapp: '💬 WhatsApp' };
  var LIVE_DEVICE = { mobile: '📱 Móvil', desktop: '💻 Escritorio' };

  /* País: bandera en imagen (Windows no dibuja los emojis de banderas) + nombre en español. */
  var liveRegionNames = null;
  try {
    liveRegionNames = new Intl.DisplayNames(['es'], { type: 'region' });
  } catch (_) {
    liveRegionNames = null;
  }
  function liveCountryName(code) {
    var c = String(code || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(c)) return 'Sin país';
    try {
      return (liveRegionNames && liveRegionNames.of(c)) || c;
    } catch (_) {
      return c;
    }
  }
  function liveFlag(code) {
    var c = String(code || '').toLowerCase();
    if (!/^[a-z]{2}$/.test(c)) return '<span class="tg-flag tg-flag--none" aria-hidden="true">🌐</span>';
    return '<img class="tg-flag" src="https://flagcdn.com/24x18/' + c + '.png" width="24" height="18" alt="" onerror="this.style.display=\'none\'" />';
  }
  function liveCountryChip(code, extra) {
    return (
      '<span class="tg-country" title="' + esc(liveCountryName(code)) + '">' +
      liveFlag(code) + '<span>' + esc(liveCountryName(code)) + (extra != null ? ' · ' + extra : '') + '</span></span>'
    );
  }

  function liveChips(rows, label, labelOf) {
    if (!rows || !rows.length) return '';
    return (
      '<div class="tg-live__facet"><span class="tg-live__lbl">' + label + '</span><div class="tg-live__vals">' +
      rows.map(function (r) {
        var text = labelOf ? labelOf(r.value) : r.value;
        return '<span class="tg-chip">' + esc(text) + ' <b>' + r.count + '</b></span>';
      }).join('') +
      '</div></div>'
    );
  }

  function liveCountries(rows) {
    if (!rows || !rows.length) return '';
    return (
      '<div class="tg-live__facet"><span class="tg-live__lbl">País</span><div class="tg-live__vals">' +
      rows.map(function (r) { return liveCountryChip(r.value, r.count); }).join('') +
      '</div></div>'
    );
  }

  /* Guía en pantalla: el asesor entra a la MISMA página del visitante con la sala en el hash; p2l-wa.js lo nombra «Asesor · …». */
  var ADVISOR_KEY = 'p2l_panel_advisor';
  function advisorName() {
    try { return localStorage.getItem(ADVISOR_KEY) || ''; } catch (_) { return ''; }
  }
  function cobrowseJoinUrl(cb) {
    if (!cb || !/^p2l[a-f0-9]{32}$/.test(String(cb.room || ''))) return '';
    var base = '';
    try {
      var u = new URL(String(cb.url || ''));
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
      // Con la query (p. ej. ?algo=two-sum&code=java del Semantic IDE): el cluster ya quitó lo sensible.
      base = u.origin + u.pathname + u.search;
    } catch (_) { return ''; }
    return base + '#&togetherjs=' + cb.room + '&p2l-asesor=' + encodeURIComponent(advisorName() || 'Asesor');
  }
  function cobrowseRowHtml(cb, p) {
    /* Sin Asistencia en línea en el plan no se muestra el link para que el asesor se una. */
    if (!planOn('liveAssist')) return '';
    if (!cb) {
      // Solo se puede asistir a quien la pidió (el visitante acepta en su pantalla): se dice claro.
      return p && p.state !== 'left'
        ? '<span class="tg-live__nocb">Navegando · aún no pidió Asistencia en línea</span>'
        : '';
    }
    var url = cobrowseJoinUrl(cb);
    return (
      '<span class="tg-live__cb">🟢 Pidió Asistencia en línea' + (cb.site ? ' en <b>' + esc(cb.site) + '</b>' : '') +
      ' · IA ✓ · ' + (cb.advisor ? 'asesor ✓' : 'sin asesor') +
      (url ? ' <a href="' + esc(url) + '" target="_blank" rel="noopener">Unirse como asesor' +
        (advisorName() ? '' : ' (pon tu nombre arriba)') + ' ↗</a>' : '') +
      '</span>'
    );
  }
  document.addEventListener('change', function (e) {
    if (!e.target || e.target.id !== 'tg-live-advisor') return;
    try { localStorage.setItem(ADVISOR_KEY, String(e.target.value || '').trim().slice(0, 40)); } catch (_) {}
    liveLastSig = '';
  });

  function liveNowHtml(live) {
    var rows = (live || []).filter(function (p) { return p.state === 'online' || p.state === 'idle' || p.cobrowse; });
    rows.sort(function (a, b) { return (b.cobrowse ? 1 : 0) - (a.cobrowse ? 1 : 0); });
    if (!rows.length) return '<p class="tg-live__none">Nadie en ' + esc(liveArea ? liveAreaLabel(liveArea) : 'tus páginas') + ' en este momento.</p>';
    return (
      '<ul class="tg-live__now">' +
      rows.slice(0, 12).map(function (p) {
        return (
          '<li class="tg-live__now-row">' +
          '<span class="tg-live__dot is-' + esc(p.state) + '" title="' + esc(LIVE_STATE[p.state] || p.state) + '"></span>' +
          liveFlag(p.country) +
          '<span class="tg-live__who"><strong>Visitante ' + esc(String(p.visitor || '').slice(0, 6)) +
          ' <em class="tg-live__badge is-' + esc(p.state) + '">' + esc(LIVE_STATE[p.state] || p.state) + '</em></strong>' +
          '<small>' + esc(liveCountryName(p.country)) + ' · ' + esc(LIVE_DEVICE[p.device] || p.device || '') +
          (p.area && !liveArea ? ' · <b>' + esc(liveAreaLabel(p.area)) + '</b>' : '') +
          ' · viendo <code>' + esc(p.path || '/') + '</code> · ' + esc(liveAgo(p.at)) + '</small>' +
          cobrowseRowHtml(p.cobrowse, p) + '</span>' +
          '</li>'
        );
      }).join('') +
      '</ul>'
    );
  }

  /* Redibuja solo si cambiaron los datos (o cada 30 s para refrescar los «hace X min»): sin parpadeo de banderas. */
  var liveLastSig = '';
  var liveLastAt = 0;
  function renderAnalytics(d) {
    var body = document.getElementById('tg-live-body');
    var dot = document.getElementById('tg-live-dot');
    if (!body) return;
    var sig = '';
    try {
      sig = JSON.stringify([d && d.counters, d && d.live, d && d.visitors, d && d.countries, d && d.sources, d && d.devices, d && d.topPaths, d && d.campaigns]);
    } catch (_) {}
    if (sig && sig === liveLastSig && Date.now() - liveLastAt < 30000 && body.querySelector('.tg-live__tiles')) return;
    liveLastSig = sig;
    liveLastAt = Date.now();
    // Conteo de visitas por sitio (7 días) para las pestañas: llega completo en «Todos los sitios».
    if (!liveArea && d && Array.isArray(d.areas)) {
      liveAreaCounts = {};
      d.areas.forEach(function (r) { if (r && r.value) liveAreaCounts[r.value] = r.count; });
    }
    var tabsEl = document.getElementById('tg-live-tabs');
    if (tabsEl) tabsEl.innerHTML = liveTabsHtml();
    if (dot) {
      dot.textContent = '● En vivo';
      dot.classList.add('is-on');
    }
    var k = (d && d.counters) || {};
    var tiles = [
      ['En línea ahora', k.online || 0, 'is-online'],
      ['Inactivos', k.idle || 0, 'is-idle'],
      ['Visitas hoy', k.visitsToday || 0, ''],
      ['Visitantes hoy', k.visitorsToday || 0, ''],
      ['Visitas · 7 días', k.visitsWeek || 0, 'is-week'],
      ['Visitantes · 7 días', k.visitorsWeek || 0, 'is-week']
    ];
    var nowRows = ((d && d.live) || []).filter(function (p) { return p.state === 'online' || p.state === 'idle'; });
    var rows = (d && d.visitors) || [];
    var facets =
      liveCountries(d && d.countries) +
      liveChips(d && d.sources, 'Origen', function (v) { return LIVE_SOURCE[v] || v; }) +
      liveChips(d && d.campaigns, 'Campañas') +
      liveChips(d && d.devices, 'Dispositivo', function (v) { return LIVE_DEVICE[v] || v; }) +
      liveChips(d && d.topPaths, 'Páginas');
    var listHtml;
    if (!rows.length) {
      listHtml = '<p class="tg-live__none">Aún no hay visitas. Cuando alguien entre a tu landing aparece aquí, en vivo.</p>';
    } else {
      listHtml =
        '<ul class="tg-live__list">' +
        rows.slice(0, 40).map(function (v) {
          var st = v.state || 'offline';
          return (
            '<li class="tg-live__row">' +
            '<span class="tg-live__dot is-' + esc(st) + '" title="' + esc(LIVE_STATE[st] || st) + '"></span>' +
            liveFlag(v.country) +
            '<span class="tg-live__who">' +
            '<strong>Visitante ' + esc(String(v.visitor || '').slice(0, 6)) + '</strong>' +
            '<small>' + esc(LIVE_STATE[st] || st) + ' · ' + esc(liveAgo(v.lastAt)) +
            ' · ' + esc(liveCountryName(v.country)) +
            (v.device ? ' · ' + esc(LIVE_DEVICE[v.device] || v.device) : '') +
            (v.source ? ' · ' + esc(LIVE_SOURCE[v.source] || v.source) : '') + '</small>' +
            (v.paths && v.paths.length
              ? '<span class="tg-live__paths">' + v.paths.map(function (p) { return '<code>' + esc(p) + '</code>'; }).join('') + '</span>'
              : '') +
            '</span>' +
            '<span class="tg-chip tg-live__visits">' + v.visits + ' visita' + (v.visits === 1 ? '' : 's') + '</span>' +
            '</li>'
          );
        }).join('') +
        '</ul>';
    }
    var html =
      '<ul class="tg-live__tiles">' +
      tiles.map(function (t) {
        return '<li class="tg-live__tile ' + t[2] + '"><b>' + t[1] + '</b><span>' + t[0] + '</span></li>';
      }).join('') +
      '</ul>' +
      (facets ? '<div class="tg-live__facets">' + facets + '</div>' : '') +
      '<div class="tg-live__split">' +
      '<div class="tg-live__col">' +
      '<h3 class="tg-live__h">Ahora en ' + esc(liveArea ? liveAreaLabel(liveArea) : 'tus páginas') + ' <span class="tg-live__count">' + nowRows.length + '</span></h3>' +
      liveNowHtml(d && d.live) +
      '</div>' +
      '<div class="tg-live__col">' +
      '<h3 class="tg-live__h">Visitantes · últimos 7 días <span class="tg-live__count">' + rows.length + '</span></h3>' +
      listHtml +
      '</div>' +
      '</div>';
    body.innerHTML = html;
  }

  function pollAnalytics() {
    if (!state.token || !document.getElementById('tg-live-body')) return;
    var asked = liveArea;
    api('/public/portal/analytics' + (asked ? '?area=' + encodeURIComponent(asked) : ''))
      .then(function (d) {
        if (asked !== liveArea) return; // cambió de pestaña mientras llegaba
        renderAnalytics(d);
      })
      .catch(function () {
        var dot = document.getElementById('tg-live-dot');
        if (dot) {
          dot.textContent = '○ Sin conexión';
          dot.classList.remove('is-on');
        }
      });
  }

  function chatsSectionHtml() {
    return (
      '<section class="tg-panel tg-board__chats tg-chats">' +
      '<div class="tg-panel__head"><h3>Chats recientes</h3>' +
      '<div class="tg-chats__status">' +
      '<span class="tg-chats__live" id="tg-chat-live">○ Conectando</span>' +
      '<span class="tg-muted" id="tg-chat-count">0 hilos</span></div></div>' +
      '<div class="tg-chats__body">' +
      '<aside class="tg-chats__list" id="tg-chat-list" aria-label="Hilos de WhatsApp"></aside>' +
      '<div class="tg-chats__thread" id="tg-chat-thread"></div>' +
      '</div></section>'
    );
  }

  /** El id viaja en la ruta (/company/<id>), en ?c= o en el hash. */
  function readCompanyId() {
    var injected = window.TG_COMPANY_ID || '';
    if (/^[a-f\d]{24}$/i.test(injected)) return String(injected).toLowerCase();
    var m = location.pathname.match(/\/company\/([a-f\d]{24})/i);
    if (m) return m[1].toLowerCase();
    var q = new URLSearchParams(location.search).get('c') || '';
    if (/^[a-f\d]{24}$/i.test(q)) return q.toLowerCase();
    var h = (location.hash || '').replace(/^#\/?(company\/)?/, '');
    return /^[a-f\d]{24}$/i.test(h) ? h.toLowerCase() : '';
  }

  function tokenKey() {
    return TOKEN_PREFIX + state.companyId;
  }

  function loadToken() {
    try {
      return localStorage.getItem(tokenKey()) || '';
    } catch (_) {
      return '';
    }
  }

  function saveToken(t) {
    try {
      if (t) localStorage.setItem(tokenKey(), t);
      else localStorage.removeItem(tokenKey());
    } catch (_) {}
  }

  /* ── API ─────────────────────────────────────────────────────────────── */

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.text().then(function (txt) {
        var data = null;
        try {
          data = txt ? JSON.parse(txt) : null;
        } catch (_) {
          data = { message: txt };
        }
        if (!res.ok) {
          var err = new Error((data && (data.message || data.error)) || 'HTTP ' + res.status);
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  /* ── pantalla de acceso ──────────────────────────────────────────────── */

  function renderGate(msg) {
    mountP2lSupportChat(false);
    var root = $('#tg-root');
    root.className = 'tg-co';
    root.innerHTML =
      '<div class="tg-gate"><div class="tg-gate__card">' +
      '<p class="tg-gate__brand">P2L</p>' +
      '<p class="tg-gate__eyebrow">Panel de empresa · Bot WhatsApp IA</p>' +
      '<p class="tg-gate__lead">Escribe la clave de empresa que te entregó el cluster. ' +
      'Solo la primera vez: después este enlace abrirá tu panel directamente.</p>' +
      (state.companyId ? '<code class="tg-gate__id">' + esc(state.companyId) + '</code>' : '') +
      (msg ? '<p class="tg-err">' + esc(msg) + '</p>' : '') +
      '<label class="tg-field"><span>Clave de empresa</span>' +
      '<input id="tg-key" type="password" autocomplete="current-password" placeholder="Clave de empresa" /></label>' +
      '<button type="button" class="tg-btn" id="tg-enter">Entrar a mi panel</button>' +
      '<p class="tg-gate__foot">¿Perdiste la clave? Escríbenos y te la regeneramos.</p>' +
      '</div></div>';

    var input = $('#tg-key');
    var btn = $('#tg-enter');
    input.focus();
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') btn.click();
    });
    btn.addEventListener('click', function () {
      var key = input.value.trim();
      if (!key) return renderGate('Escribe tu clave de empresa.');
      btn.disabled = true;
      btn.textContent = 'Entrando…';
      api('/public/portal/login', {
        method: 'POST',
        body: { companyId: state.companyId, companyKey: key }
      })
        .then(function (out) {
          state.token = out.token;
          saveToken(out.token);
          state.company = out.company;
          state.connection = out.connection;
          renderPanel();
        })
        .catch(function (e) {
          renderGate(e.message || 'No pudimos validar la clave.');
        });
    });
  }

  /* ── panel ───────────────────────────────────────────────────────────── */

  function geoUsageHtml(c) {
    var g = c.components && c.components.geoapify;
    var u = c.geoUsage;
    if (!planOn('geoapify')) return '';
    if (!(g && g.enabled) && resourceState('geoapify') !== 'shared') {
      return (
        '<section class="tg-panel tg-board__geo">' +
        '<div class="tg-panel__head"><h3>Mapas sin conectar</h3></div>' +
        '<p class="tg-muted">Georreferenciación (direcciones, rutas, movilidad). ' +
        'Tu plan la incluye.</p><button type="button" class="tg-btn sm" data-open="geoapify">Conectar Geoapify</button>' +
        '</section>'
      );
    }
    u = u || { requests: 0, monthRequests: 0 };
    var last = u.lastCall && u.lastCall.at ? formatWhen(u.lastCall.at) : '';
    return (
      '<section class="tg-panel tg-board__geo">' +
      '<div class="tg-panel__head"><h3>Consultas de hoy</h3></div>' +
      '<div class="tg-ai__row"><span class="tg-ai__big">' + (u.requests || 0) + '<small> consultas hoy</small></span></div>' +
      '<p class="tg-muted tg-ai__line">' + (u.monthRequests || 0) + ' en el mes' +
      (u.errors ? ' · ' + u.errors + ' con error' : '') +
      (last ? ' · última ' + esc(last) : '') +
      '</p></section>'
    );
  }

  function patchGeoUsage(company) {
    if (!company || !state.company) return;
    state.company.geoUsage = company.geoUsage;
    state.company.components = company.components || state.company.components;
    var host = document.querySelector('.tg-board__geo');
    var html = geoUsageHtml(state.company);
    if (!html) {
      if (host) host.remove();
      return;
    }
    if (!host) {
      var ai = document.querySelector('.tg-board__ai');
      if (!ai) return;
      var wrap = document.createElement('div');
      wrap.innerHTML = html;
      if (wrap.firstElementChild) ai.insertAdjacentElement('afterend', wrap.firstElementChild);
      return;
    }
    var wrap2 = document.createElement('div');
    wrap2.innerHTML = html;
    if (wrap2.firstElementChild) host.replaceWith(wrap2.firstElementChild);
  }

  function aiUsageHtml(u) {
    if (!u) return '';
    var chip = u.shared ? (u.groqEnabled ? 'Compartida por P2L' : '') : u.model;
    var head = '<section class="tg-panel tg-board__ai"><div class="tg-panel__head"><h3>Respuestas de hoy</h3>' + (chip ? '<span class="tg-chip">' + esc(chip) + '</span>' : '') + '</div>';
    if (!u.groqEnabled) {
      return head + '<p class="tg-muted">Tu agente responde con el mensaje base, sin IA. Pon la clave de Groq de tu empresa para activarla.</p>' +
        '<button type="button" class="tg-btn sm" data-open="groq">Poner mi clave</button></section>';
    }
    var fill =
      u.quotaExhausted || u.percentUsed >= 95
        ? ' tg-ai__fill--danger'
        : u.percentUsed >= 75
          ? ' tg-ai__fill--warn'
          : '';
    var extra = '';
    if (u.fallbacks || u.errors) {
      extra +=
        '<p class="tg-muted tg-ai__line">' + u.fallbacks + ' respuestas sin IA hoy' +
        (u.errors ? ' · ' + u.errors + ' con error' : '') + '</p>';
    }
    if (u.lastCall) {
      extra +=
        '<p class="tg-muted tg-ai__line">Última: ' + esc(formatWhen(u.lastCall.at)) + ' · ' +
        (u.lastCall.source === 'groq' ? 'generada con IA' : 'mensaje base') +
        (u.lastCall.error ? ' · ' + esc(u.lastCall.error) : '') + '</p>';
    }
    return (
      head +
      '<div class="tg-ai__row"><span class="tg-ai__big">' + u.requests +
      '<small> / ' + u.limit + ' respuestas con IA hoy</small></span>' +
      (u.shared ? '' : '<span class="tg-ai__cost">' + formatUsd(u.costUsd.total) + '</span>') + '</div>' +
      '<div class="tg-ai__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      u.percentUsed + '"><div class="tg-ai__fill' + fill + '" style="width:' + u.percentUsed + '%"></div></div>' +
      (u.shared
        ? '<p class="tg-muted tg-ai__line">Mes ' + esc(u.month.key) + ': ' + u.month.requests + ' respuestas' + (u.quotaExhausted ? '<strong class="tg-ai__warn"> · cupo agotado</strong>' : '') + '</p>'
        : '<p class="tg-muted tg-ai__line">' + formatTokens(u.promptTokens) + ' tok entrada · ' +
      formatTokens(u.completionTokens) + ' tok salida · ' + u.tokenPercentUsed +
      '% del cupo diario de tokens' +
      (u.quotaExhausted ? '<strong class="tg-ai__warn"> · cupo agotado</strong>' : '') + '</p>' +
      '<p class="tg-muted tg-ai__line">Mes ' + esc(u.month.key) + ': ' + u.month.requests +
      ' respuestas · ' + formatTokens(u.month.totalTokens) + ' tok · <strong>' +
      formatUsd(u.month.costUsd.total) + '</strong></p>') +
      extra +
      '</section>'
    );
  }

  /* Disponible en el plan: marcada y, si es interna, con todas las externas que consume (INTERNAL_REQUIRES). */
  /* Guía en pantalla (co-navegación con agente IA + asesor): cómo funciona y qué falta para activarla. */
  function cobrowseGuideHtml(c) {
    var areas = (Array.isArray(c.areas) ? c.areas : []).filter(function (a) { return a && a.active !== false && a.key; });
    var withSkill = areas.filter(function (a) { return a.skillUrl; });
    var key = (withSkill[0] || areas[0] || {}).key || 'onboarding';
    var checks = [
      { ok: planOn('liveAssist'), label: 'Plan con Asistencia en línea.', hint: planOn('liveAssist') ? 'Incluida en tu plan.' : 'Disponible desde el plan Growth.' },
      { ok: withSkill.length > 0, label: 'Un área activa con su skill.', hint: withSkill.length ? 'El agente atenderá la guía con ese skill.' : 'Crea el área de tu landing y pega la URL de su skill.md.' },
      { ok: null, label: 'Script con la guía en tu landing.', hint: 'Agrega a tu etiqueta p2l-wa.js: data-monitor="' + esc(key) + '" data-cobrowse="on". Si tu página ya tiene su botón: data-headless="1" y llama P2LWA.cobrowse() desde él.' },
      { ok: null, label: 'Link de monitor para el asesor.', hint: 'Pídelo a Soporte P2L para cada área. Ahí el asesor ve quién pide guía y toca «Unirse como asesor».' }
    ];
    var items = checks.map(function (k) {
      var cls = k.ok === true ? 'is-ok' : k.ok === false ? 'is-todo' : 'is-opt';
      var icon = k.ok === true ? '✓' : k.ok === false ? '!' : '○';
      return '<li class="' + cls + '"><span class="tg-cbg__icon">' + icon + '</span><span><b>' + k.label + '</b> ' + k.hint + '</span></li>';
    }).join('');
    return (
      '<section class="tg-cbg tg-field--wide">' +
      '<strong>Guía en pantalla · asistida por el agente IA y un asesor</strong>' +
      '<p>El visitante, el agente IA del área y un asesor humano navegan juntos tu página, en vivo.</p>' +
      '<ol>' +
      '<li><b>El visitante acepta</b> en el panel del botón («Guía en pantalla»). Nada se carga antes.</li>' +
      '<li><b>El agente IA ya está ahí:</b> saluda, responde con el skill del área y lo lleva a la sección que responde.</li>' +
      '<li><b>El asesor se suma</b> desde el monitor del área; el agente sigue en paralelo. De noche atiende solo el agente.</li>' +
      '<li><b>Todo queda medido</b> en el monitor del área: inicio, asesor y duración.</li>' +
      '</ol>' +
      '<p class="tg-cbg__sub">Qué hay que hacer para activarla</p><ul>' + items + '</ul>' +
      '<p class="tg-muted">Nunca se comparten contraseñas, tarjetas, correos ni teléfonos; marca con <code>data-p2l-private</code> lo que no deba verse. Para bloques sin título usa <code>data-p2l-section="…"</code>.</p>' +
      '</section>'
    );
  }

  function planOn(id) {
    if (!planOnRaw(id)) return false;
    return missingExternals(id, planOnRaw).length === 0;
  }

  function planOnRaw(id) {
    if (isEnterprise() && id !== 'github' && id !== 'landing') return true;
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    if (caps && typeof caps[id] === 'boolean') return caps[id] === true;
    return id !== 'devopsChat';
  }

  function markPlanOff(el) {
    if (!el || el.classList.contains('is-plan-off')) return;
    el.classList.add('is-plan-off');
    el.querySelectorAll('input, textarea, select, button').forEach(function (node) {
      node.disabled = true;
    });
    if (!el.querySelector('.tg-plan-lock')) {
      var note = document.createElement('p');
      note.className = 'tg-plan-lock';
      note.textContent = 'Tu plan no incluye esta habilidad.';
      el.insertBefore(note, el.firstChild);
    }
  }

  function applyPlanLocks() {
    if (!planOn('groq')) markPlanOff(document.querySelector('.tg-board__ai'));
    if (!planOn('chat')) markPlanOff(document.querySelector('.tg-board__chats'));
  }

  function isEnterprise() {
    var c = state.company || {};
    if (c.enterprise) return true;
    var spec = c.planSpec || {};
    var code = String(spec.code || '').toLowerCase();
    var name = String(spec.name || '').toLowerCase();
    return code === 'enterprise' || name === 'enterprise' || Number(c.plan) === 4;
  }

  /* ——— Paneles traspilados (MCP de white labels contratados en el Nitro Cluster) ———
   * El catálogo llega como window.TG_PANEL_ASSETS (lo inyecta clusterWaPanelPublish al publicar).
   * Contratado = fila { name: 'asset:<id>', type: 'panel', url, kind: '' } en company.mcpServers.
   */
  var ASSET_PREFIX = 'asset:';
  var MAX_MCP_ROWS = 20;
  var WHITE_LABEL_BASE = 'https://www.refactorii.com/p2l-tenant';
  /* Catálogo único inyectado al publicar (modelos_back/config/panelAssets.json). */
  var MCP_ASSET_CATALOG = Array.isArray(window.TG_PANEL_ASSETS) ? window.TG_PANEL_ASSETS.filter(function (a) {
    return a && typeof a.id === 'string' && typeof a.path === 'string';
  }) : [];
  /* Ids de habilidades de plan del cluster (PLAN_CAPABILITY_DEFS). */
  /* Externas = servicios que conecta la empresa; internas = lo que el cluster construye encima.
   * Misma tabla que src/config/capabilityTiers.js (una prueba verifica que coincidan). */
  var EXTERNAL_CAPABILITIES = ['github', 'groq', 'dropbox', 'whatsapp', 'atlas', 'geoapify'];
  var INTERNAL_REQUIRES = {"plans":["github"],"landing":["github"],"devopsChat":["github"],"analytics":["github","whatsapp"],"liveAssist":["github","whatsapp"],"skill":["groq","whatsapp"],"chat":["whatsapp","groq"],"coachMonitor":["groq"],"mobility":["geoapify"],"cad":["geoapify"]};
  function requiredExternals(id) {
    if (INTERNAL_REQUIRES[id]) return INTERNAL_REQUIRES[id].slice();
    for (var i = 0; i < MCP_ASSET_CATALOG.length; i++) {
      if (MCP_ASSET_CATALOG[i].id === id) return (MCP_ASSET_CATALOG[i].requires || [MCP_ASSET_CATALOG[i].dependsOn]).filter(function (e) { return EXTERNAL_CAPABILITIES.indexOf(e) >= 0; });
    }
    return [];
  }
  function missingExternals(id, includes) {
    if (EXTERNAL_CAPABILITIES.indexOf(id) >= 0) return [];
    return requiredExternals(id).filter(function (e) { return !includes(e); });
  }
  var PLAN_CAPABILITY_IDS = ['github', 'groq', 'dropbox', 'whatsapp', 'atlas', 'geoapify', 'plans', 'skill', 'chat', 'mobility', 'cad', 'devopsChat', 'landing', 'coachMonitor', 'analytics', 'liveAssist'];

  function assetById(id) {
    for (var i = 0; i < MCP_ASSET_CATALOG.length; i++) if (MCP_ASSET_CATALOG[i].id === id) return MCP_ASSET_CATALOG[i];
    return null;
  }
  function isAssetKind(kind) {
    return typeof kind === 'string' && kind.indexOf(ASSET_PREFIX) === 0 && Boolean(assetById(kind.slice(ASSET_PREFIX.length)));
  }
  function assetIdOf(kind) {
    return isAssetKind(kind) ? kind.slice(ASSET_PREFIX.length) : '';
  }
  function sanitizePanelUrl(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 500 || /\s/.test(s)) return '';
    try {
      var u = new URL(s);
      return u.protocol === 'https:' ? u.toString() : '';
    } catch (e) {
      return '';
    }
  }
  /* La vista previa embebida solo carga paneles de refactorii.com; el resto se abre en pestaña nueva. */
  function isTrustedPanelHost(raw) {
    var safe = sanitizePanelUrl(raw);
    if (!safe) return false;
    var host = new URL(safe).hostname.toLowerCase();
    return host === 'refactorii.com' || /\.refactorii\.com$/.test(host);
  }
  function mcpRows(c) {
    return (Array.isArray(c && c.mcpServers) ? c.mcpServers : []).filter(function (r) { return r && typeof r === 'object'; });
  }
  /* El panel se abre con la empresa que lo contrató: el white label carga su configuración. */
  function assetPanelUrl(url, companyId, assetId) {
    var safe = sanitizePanelUrl(url);
    if (!safe) return '';
    if (!/^[a-f\d]{24}$/i.test(String(companyId || '')) || !assetById(assetId)) return safe;
    var u = new URL(safe);
    u.searchParams.set('nitroCompany', String(companyId));
    u.searchParams.set('nitroAsset', assetId);
    return u.toString();
  }
  function cleanMcpRow(r) {
    return { name: String(r.name || ''), type: String(r.type || 'sse'), url: String(r.url || ''), kind: String(r.kind || '') };
  }
  function assetRowOf(c, id) {
    var rows = mcpRows(c);
    for (var i = 0; i < rows.length; i++) if (rows[i].name === ASSET_PREFIX + id) return rows[i];
    return null;
  }
  function contractedAssets(c) {
    return MCP_ASSET_CATALOG.filter(function (a) { return Boolean(assetRowOf(c, a.id)); }).map(function (a) {
      return { id: a.id, label: a.label, hint: a.hint, url: sanitizePanelUrl(assetRowOf(c, a.id).url) || (WHITE_LABEL_BASE + a.path) };
    });
  }
  /* Lista completa para section:'mcp' (reemplaza): conserva todas las filas y cambia solo la del panel. */
  function mcpWithAsset(c, id, url, keep) {
    var rest = mcpRows(c).filter(function (r) { return r.name !== ASSET_PREFIX + id; }).map(cleanMcpRow);
    if (!keep) return rest;
    if (rest.length >= MAX_MCP_ROWS) throw new Error('Ya hay ' + MAX_MCP_ROWS + ' MCP: quita uno primero.');
    var a = assetById(id);
    rest.push({ name: ASSET_PREFIX + id, type: 'panel', url: sanitizePanelUrl(url) || (WHITE_LABEL_BASE + a.path), kind: '' });
    return rest;
  }
  /* Autogestión: el plan incluye el panel (agentCapabilities[id] === true, o enterprise). */
  function assetSelfManaged(id) {
    if (isEnterprise()) return true;
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    return Boolean(caps && caps[id] === true);
  }
  function capacityCount(c) {
    var included = PLAN_CAPABILITY_IDS.filter(function (id) { return planOn(id); }).length;
    var assets = contractedAssets(c).length;
    var ext = EXTERNAL_CAPABILITIES.filter(function (id) { return planOn(id); }).length;
    return {
      included: included,
      total: PLAN_CAPABILITY_IDS.length,
      assets: assets,
      acquired: included + assets,
      external: { on: ext, total: EXTERNAL_CAPABILITIES.length },
      internal: { on: included - ext, total: PLAN_CAPABILITY_IDS.length - EXTERNAL_CAPABILITIES.length + MCP_ASSET_CATALOG.length },
      contracted: assets
    };
  }

  /* URL de la landing que el cluster creó con la empresa (repo en GitHub Pages con su p2l-wa.js).
   * Si no viene guardada y el panel vive en …/company/<id>/, la landing es la raíz de ese mismo sitio. */
  function landingUrlOf(c) {
    var u = String((c && c.landingUrl) || '').trim();
    if (/^https?:\/\//i.test(u)) return u;
    var m = String(location.pathname || '').match(/^(.*?)\/company\/[a-f\d]{24}/i);
    if (m && /github\.io$/i.test(location.hostname)) return location.origin + (m[1] || '') + '/';
    return '';
  }
  function landingShort(u) {
    return String(u || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }

  /* ——— Blockchain contable: los cuatro movimientos del mes, sus documentos y los totales del año ———
   * Aparece cuando el cluster asigna Dropbox (agente de documentos) a la empresa. El libro lo arma el servidor.
   */
  var LEDGER_KINDS = [
    { id: 'cxc', name: 'CxC', hint: 'Cuentas por cobrar', open: 'Por cobrar', done: 'Cobrada' },
    { id: 'cxp', name: 'CxP', hint: 'Cuentas por pagar', open: 'Por pagar', done: 'Pagada' },
    { id: 'ingreso', name: 'Ingreso', hint: 'Lo que entró' },
    { id: 'egreso', name: 'Egreso', hint: 'Lo que salió' }
  ];
  var LEDGER_FILES = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.heic,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.xml,.odt,.ods';
  var LEDGER_MAX_BYTES = 5 * 1024 * 1024;

  function ledgerOn(c) {
    var d = (c && c.components && c.components.documents) || {};
    return Boolean(d.enabled && planOn('dropbox'));
  }

  function formatCop(n) {
    var v = Math.round(Number(n) || 0);
    return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('es-CO');
  }

  function ledgerMonthName(key) {
    var names = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    return (names[Number(String(key).slice(5)) - 1] || '') + ' ' + String(key).slice(0, 4);
  }

  function ledgerSectionHtml(c) {
    if (!ledgerOn(c)) return '';
    return '<section class="tg-panel tg-board__ledger" id="tg-ledger">' +
      '<div class="tg-panel__head"><h3>Movimientos del año</h3><span id="tg-ledger-years"></span></div>' +
      '<p class="tg-err tg-hidden" id="tg-ledger-err" role="alert"></p>' +
      '<div id="tg-ledger-body"><p class="tg-muted">Cargando tu libro…</p></div></section>';
  }

  function ledgerFilesHtml(files) {
    return (files || []).map(function (f) {
      return /^https:\/\//i.test(f.url || '')
        ? '<a href="' + esc(f.url) + '" target="_blank" rel="noopener noreferrer">Ver ' + esc(f.name) + ' ↗</a>'
        : '<span title="' + esc(f.url) + '">' + esc(f.name) + ' (en Dropbox)</span>';
    }).join('');
  }

  function ledgerVoidHtml(id) {
    if (!id) return '';
    return state.ledgerVoid === id
      ? '<span class="tg-ledger__confirm">¿Quitar este documento del libro? ' +
        '<button type="button" data-ledger-void-yes="' + esc(id) + '">Sí, anular</button>' +
        '<button type="button" data-ledger-void="">No</button></span>'
      : '<button type="button" class="tg-ledger__void" data-ledger-void="' + esc(id) + '">Anular</button>';
  }

  function ledgerRowHtml(kind, m, monthKey) {
    var status = '';
    if (kind.open) {
      status = m.coveredIn
        ? '<span class="tg-ledger__st is-done">' + kind.done + (m.coveredIn !== monthKey ? ' en ' + ledgerMonthName(m.coveredIn) : '') + '</span>'
        : '<span class="tg-ledger__st is-open">' + kind.open + '</span>';
    }
    return '<li><div class="tg-ledger__line"><span>' + esc(m.concept || kind.name) + '</span><b>' +
      (m.amountCop == null ? 'Sin valor' : formatCop(m.amountCop)) + '</b></div>' +
      '<div class="tg-ledger__meta">' + status +
      (m.files.length ? ledgerFilesHtml(m.files) : '<span>Sin documento</span>') + ledgerVoidHtml(m.documentId) + '</div></li>';
  }

  function ledgerFormHtml(kind, monthKey) {
    return '<form class="tg-ledger__form" id="tg-ledger-form">' +
      '<strong>Subir ' + kind.name + ' de ' + ledgerMonthName(monthKey) + '</strong>' +
      '<label class="tg-field"><span>Documento (máximo 5 MB)</span><input type="file" id="tg-ledger-file" accept="' + LEDGER_FILES + '" required /></label>' +
      '<label class="tg-field"><span>Valor en pesos</span><input id="tg-ledger-amount" inputmode="decimal" placeholder="164.600" autocomplete="off" required /></label>' +
      '<label class="tg-field"><span>Concepto</span><input id="tg-ledger-concept" maxlength="200" placeholder="Renovación dominio" autocomplete="off" /></label>' +
      '<div class="tg-ledger__actions"><button type="submit" class="tg-btn sm">Guardar</button>' +
      '<button type="button" class="tg-btn ghost sm" data-ledger-add="">Cancelar</button></div></form>';
  }

  function ledgerCardHtml(kind, month, canUpload) {
    var rows = month.movements.filter(function (m) { return m.kind === kind.id; });
    return '<article class="tg-ledger__card is-' + kind.id + '">' +
      '<header><div><h3>' + kind.name + '</h3><small>' + kind.hint + '</small></div><b>' + formatCop(month.totals[kind.id]) + '</b></header>' +
      (rows.length
        ? '<ul>' + rows.map(function (m) { return ledgerRowHtml(kind, m, month.monthKey); }).join('') + '</ul>'
        : '<p class="tg-muted">Sin movimientos este mes.</p>') +
      (!canUpload ? '' : state.ledgerForm === kind.id
        ? ledgerFormHtml(kind, month.monthKey)
        : '<button type="button" class="tg-btn ghost sm" data-ledger-add="' + kind.id + '">Subir documento</button>') +
      '</article>';
  }

  function ledgerSelection() {
    var years = (state.ledger && state.ledger.years) || [];
    var year = years.filter(function (y) { return y.year === state.ledgerYear; })[0] || years[years.length - 1];
    if (!year) return null;
    var month = year.months.filter(function (m) { return m.monthKey === state.ledgerMonth; })[0] ||
      year.months.filter(function (m) { return m.monthKey === state.ledger.currentMonth; })[0] ||
      year.months[year.months.length - 1];
    return { years: years, year: year, month: month };
  }

  function renderLedger() {
    var body = document.getElementById('tg-ledger-body');
    var sel = body && ledgerSelection();
    if (!sel) return;
    var y = sel.year;
    var m = sel.month;
    document.getElementById('tg-ledger-years').innerHTML = sel.years.map(function (row) {
      return '<button type="button" class="tg-co__tab' + (row === y ? ' is-on' : '') + '" aria-pressed="' + (row === y) + '" data-ledger-year="' + row.year + '">' + row.year + '</button>';
    }).join(' ');
    var tiles = [
      ['Entró en ' + y.year, y.entered, ''],
      ['Salió en ' + y.year, y.left, ''],
      [y.year < Number(state.ledger.currentMonth.slice(0, 4)) ? 'Saldo al cierre de ' + y.year : 'Lo que hay', y.balance, 'is-balance'],
      ['Por cobrar', y.receivable, ''],
      ['Por pagar', y.payable, '']
    ];
    var canUpload = state.ledger.connected && m.monthKey <= state.ledger.currentMonth;
    body.innerHTML =
      '<dl class="tg-ledger__tiles">' + tiles.map(function (t) {
        return '<div class="' + t[2] + '"><dt>' + t[0] + '</dt><dd>' + formatCop(t[1]) + '</dd></div>';
      }).join('') + '</dl>' +
      (state.ledger.connected ? '' : '<p class="tg-upgrade tg-upgrade--compact">Conecta tu Dropbox para empezar a subir documentos. ' +
        '<button type="button" class="tg-btn sm" data-ledger-connect>Conectar mi Dropbox</button></p>') +
      '<div class="tg-ledger__months" aria-label="Meses">' + y.months.map(function (row) {
        return '<button type="button" class="tg-co__tab' + (row === m ? ' is-on' : '') + '" aria-pressed="' + (row === m) + '" data-ledger-month="' + row.monthKey + '">' + row.label + '</button>';
      }).join('') + '</div>' +
      '<div class="tg-ledger__cards">' + LEDGER_KINDS.map(function (k) { return ledgerCardHtml(k, m, canUpload); }).join('') + '</div>' +
      (m.loose.length
        ? '<div class="tg-ledger__loose"><strong>Documentos sin movimiento</strong><p class="tg-muted">Llegaron sin valor o no coinciden con ningún movimiento del mes. No suman.</p><ul>' +
          m.loose.map(function (d) {
            return '<li><div class="tg-ledger__line"><span>' + esc(d.label) + '</span>' + (d.amountCop ? '<b>' + formatCop(d.amountCop) + '</b>' : '') + '</div>' +
              '<div class="tg-ledger__meta">' + ledgerFilesHtml(d.files) + ledgerVoidHtml(d.documentId) + '</div></li>';
          }).join('') + '</ul></div>'
        : '') +
      '<p class="tg-ledger__block">Saldo al cierre de ' + m.label.toLowerCase() + ': <b>' + formatCop(m.balance) + '</b> · Bloque ' + m.block +
      ' · <span title="' + esc(m.hash) + '">huella ' + esc(m.hash.slice(0, 12)) + '</span></p>';
  }

  function ledgerError(e) {
    if (e.status === 401) return onError(e);
    var box = document.getElementById('tg-ledger-err');
    if (!box) return;
    box.textContent = e.message || 'No se pudo abrir el libro.';
    box.classList.remove('tg-hidden');
  }

  function ledgerErrorClear() {
    var box = document.getElementById('tg-ledger-err');
    if (box) box.classList.add('tg-hidden');
  }

  function loadLedger() {
    if (!ledgerOn(state.company)) return;
    var companyId = state.companyId;
    api('/public/portal/blockchain').then(function (out) {
      if (companyId !== state.companyId) return;
      state.ledger = out;
      /* Con un formulario abierto no se repinta: se perdería lo que la persona escribe. */
      if (!state.ledgerForm) renderLedger();
    }).catch(function (e) {
      var body = document.getElementById('tg-ledger-body');
      if (body && !state.ledger) body.innerHTML = '<button type="button" class="tg-btn ghost sm" data-ledger-retry>Reintentar</button>';
      ledgerError(e);
    });
  }

  function readFileBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).replace(/^[^,]*,/, '')); };
      reader.onerror = function () { reject(new Error('No se pudo leer el documento.')); };
      reader.readAsDataURL(file);
    });
  }

  function submitLedger(ev) {
    ev.preventDefault();
    var form = ev.target;
    var file = document.getElementById('tg-ledger-file').files[0];
    var button = form.querySelector('[type="submit"]');
    ledgerErrorClear();
    if (!file) return ledgerError(new Error('Elige el documento.'));
    if (file.size > LEDGER_MAX_BYTES) return ledgerError(new Error('El documento supera 5 MB. Por WhatsApp puedes enviar hasta 16 MB.'));
    var body = {
      kind: state.ledgerForm,
      monthKey: ledgerSelection().month.monthKey,
      amount: fieldVal('tg-ledger-amount'),
      concept: fieldVal('tg-ledger-concept'),
      fileName: file.name
    };
    button.disabled = true;
    button.textContent = 'Guardando…';
    readFileBase64(file).then(function (base64) {
      body.fileBase64 = base64;
      return api('/public/portal/blockchain/documents', { method: 'POST', body: body });
    }).then(function (out) {
      state.ledger = out;
      state.ledgerForm = '';
      renderLedger();
      flash('note', 'Documento registrado en el libro.');
    }).catch(function (e) {
      button.disabled = false;
      button.textContent = 'Guardar';
      ledgerError(e);
    });
  }

  function onLedgerClick(ev) {
    var btn = ev.target.closest('button');
    if (!btn) return;
    var d = btn.dataset;
    if ('ledgerConnect' in d) return openToolModal('dropbox');
    if ('ledgerRetry' in d) { ledgerErrorClear(); return loadLedger(); }
    if ('ledgerVoidYes' in d) {
      btn.disabled = true;
      ledgerErrorClear();
      api('/public/portal/blockchain/documents/' + encodeURIComponent(d.ledgerVoidYes) + '/void', { method: 'POST' }).then(function (out) {
        state.ledger = out;
        state.ledgerVoid = '';
        renderLedger();
      }).catch(function (e) { btn.disabled = false; ledgerError(e); });
      return;
    }
    if ('ledgerYear' in d) { state.ledgerYear = Number(d.ledgerYear); state.ledgerMonth = ''; state.ledgerForm = ''; }
    else if ('ledgerMonth' in d) { state.ledgerMonth = d.ledgerMonth; state.ledgerForm = ''; }
    else if ('ledgerAdd' in d) state.ledgerForm = d.ledgerAdd;
    else if ('ledgerVoid' in d) state.ledgerVoid = d.ledgerVoid;
    else return;
    ledgerErrorClear();
    renderLedger();
    var file = document.getElementById('tg-ledger-file');
    if ('ledgerAdd' in d && file) file.focus();
  }

  function bindLedger() {
    var host = document.getElementById('tg-ledger');
    if (!host) return;
    state.ledgerForm = '';
    state.ledgerVoid = '';
    host.addEventListener('click', onLedgerClick);
    host.addEventListener('submit', submitLedger);
    if (state.ledger) renderLedger();
    loadLedger();
  }

  var LOGO = {
    groq: '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#F55036"/><path fill="#fff" d="M7.2 16.4 12 5.6l4.8 10.8h-2.1l-.9-2.1H10.2l-.9 2.1H7.2zm4.8-9.1-1.6 3.8h3.2L12 7.3z"/></svg>',
    dropbox: '<svg viewBox="0 0 24 24"><path fill="#0061FF" d="M6 1.5 12 5.4 6 9.3 0 5.4 6 1.5zm12 0 6 3.9-6 3.9-6-3.9 6-3.9zM0 13.2 6 9.3l6 3.9L6 17.1 0 13.2zm18-3.9 6 3.9L18 17.1l-6-3.9 6-3.9zM6 18.4l6-3.9 6 3.9-6 3.9-6-3.9z"/></svg>',
    whatsapp: '<svg viewBox="0 0 24 24"><path fill="#25D366" d="M12.04 2C6.58 2 2.15 6.4 2.15 11.83c0 1.74.46 3.44 1.34 4.94L2 22l5.39-1.41a10.1 10.1 0 0 0 4.65 1.18h.01c5.46 0 9.89-4.4 9.89-9.83C21.94 6.4 17.5 2 12.04 2zm5.76 13.86c-.24.68-1.4 1.25-1.94 1.33-.5.07-1.12.1-1.81-.11-.41-.13-.94-.31-1.62-.6-2.85-1.23-4.71-4.1-4.85-4.29-.14-.19-1.15-1.53-1.15-2.92 0-1.39.73-2.07 1-2.36.24-.26.64-.38 1.02-.38.12 0 .23 0 .33.01.3.01.45.03.65.5.24.58.82 2 .89 2.15.07.14.12.31.02.5-.09.19-.14.31-.28.48-.14.16-.29.36-.41.48-.14.14-.28.28-.12.55.16.26.71 1.17 1.52 1.9 1.05.93 1.93 1.22 2.2 1.36.28.14.44.12.6-.07.16-.19.69-.8.87-1.08.19-.26.37-.22.62-.13.26.1 1.62.76 1.9.9.28.14.46.21.53.33.07.12.07.68-.17 1.36z"/></svg>',
    atlas: '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#001E2B"/><path fill="#00ED64" d="M12.2 3.2c.6 2.2-.2 3.6-1.4 5.1 2.4.2 4.8-.4 7.2-2.2-.4 5.2-.2 9.6-2.8 12.8-1.7 2.2-4 3.2-6.4 2.8.1-2.1.6-5 2.3-8.6-1.7 2.7-2.6 5.2-2.9 7.5-2.3-.4-3.8-2.2-3.8-4.8 0-4.4 2.4-8.4 6.6-11.8.4-.3.8-.6 1.2-.8z"/></svg>',
    geoapify: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#0B6E4F"/><path fill="#fff" d="M12 4.6c-3.1 0-5.4 2.3-5.4 5.3 0 4 5.4 9.5 5.4 9.5s5.4-5.5 5.4-9.5c0-3-2.3-5.3-5.4-5.3zm0 7.2a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8z"/></svg>',
    github: '<svg viewBox="0 0 24 24"><path fill="#0f172a" d="M12 1.500A10.500 10.500 0 0 0 8.680 21.960c.525.097.717-.228.717-.506 0-.25-.010-.91-.014-1.786-2.920.634-3.537-1.408-3.537-1.408-.478-1.213-1.166-1.536-1.166-1.536-.953-.651.072-.638.072-.638 1.054.074 1.609 1.082 1.609 1.082.937 1.605 2.458 1.141 3.057.873.095-.679.367-1.142.667-1.404-2.331-.265-4.782-1.166-4.782-5.188 0-1.146.409-2.083 1.081-2.817-.108-.265-.468-1.332.103-2.777 0 0 .881-.282 2.887 1.076a10.060 10.060 0 0 1 5.256 0c2.005-1.358 2.885-1.076 2.885-1.076.572 1.445.212 2.512.104 2.777.673.734 1.080 1.671 1.080 2.817 0 4.032-2.455 4.920-4.794 5.180.377.324.713.965.713 1.945 0 1.404-.013 2.537-.013 2.881 0 .281.189.608.722.505A10.500 10.500 0 0 0 12 1.500z"/></svg>',
    p2l: '<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1a9f63"/><text x="16" y="21" text-anchor="middle" fill="#fff" font-size="11" font-weight="700" font-family="Inter,Arial">P2L</text></svg>'
  };


  var modalKind = '';

  /* ── Áreas · skills por landing ──────────────────────────────────────────
   * La empresa nace con un skill base (skills/negocio.md) que usa la landing creada con ella y toda visita
   * sin área: se muestra fijo como «Skill base de onboarding». Las áreas se guardan con
   * PATCH /public/portal/company { areas } (mismo validador que el cluster: normalizeAreas). */
  var areasDraft = [];

  /* Plan Free: skill base fijo. */
  function skillLocked() {
    return Boolean(state.company && state.company.skillLocked);
  }
  function upgradeHtml(kind) {
    var link = '<a class="tg-upgrade__cta" href="https://www.refactorii.com/whatsapp-ia-bot/#planes" target="_blank" rel="noopener">Ver planes →</a>';
    if (kind === 'skill') {
      return '<div class="tg-upgrade tg-field--wide"><strong>Skill base del plan Free · no editable</strong>' +
        '<p>Tu agente atiende con este skill: saluda, toma el nombre y la necesidad de cada cliente y te deja la conversación en el panel. ' +
        'Para enseñarle tu negocio (precios, horarios, productos) y escribir tus propios skills por área, pasa al plan <strong>Starter</strong>.</p>' + link + '</div>';
    }
    return '';
  }

  function baseOnboardingSkill(c) {
    var sk = (c && Array.isArray(c.skills) && c.skills[0]) || {};
    var text = String(sk.content || '');
    var line = text.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l && l.charAt(0) !== '#'; })[0] || '';
    return { path: sk.path || 'skills/negocio.md', excerpt: line.slice(0, 160), hasContent: Boolean(text.trim()) };
  }

  function baseOnboardingHtml(c, inModal) {
    var b = baseOnboardingSkill(c);
    return (
      '<div class="tg-ared__row tg-ared__row--base">' +
      '<div class="tg-ared__top"><strong>Skill base de onboarding</strong><code>' + esc(b.path) + '</code>' +
      '<span class="tg-ared__pill is-on">Por defecto</span></div>' +
      '<p class="tg-muted">Lo usa la landing creada con la empresa y toda visita que llegue sin área.' +
      (b.excerpt ? ' <em>«' + esc(b.excerpt) + '»</em>' : '') + '</p>' +
      (skillLocked()
        ? '<p class="tg-muted">Es el skill fijo del plan Free: no se edita. Pasa a Starter para escribir tus propios skills.</p>'
        : inModal || !planOn('skill') ? '' : '<button type="button" class="tg-btn ghost sm" data-open="skill">Editar skill</button>') +
      '</div>'
    );
  }

  function areaRowHtml(a, i) {
    return (
      '<div class="tg-ared__row' + (a.active === false ? ' is-off' : '') + '" data-area="' + i + '">' +
      '<div class="tg-ared__top"><strong>' + esc(a.label || 'Área nueva') + '</strong>' + (a.key ? '<code>' + esc(a.key) + '</code>' : '') +
      '<label class="tg-check"><input data-k="active" type="checkbox"' + (a.active === false ? '' : ' checked') + ' /> Activa</label>' +
      '<button type="button" class="tg-btn ghost sm" data-area-del="' + i + '">Quitar</button></div>' +
      '<div class="tg-ared__grid">' +
      '<label class="tg-field">Nombre<input data-k="label" maxlength="60" value="' + esc(a.label) + '" placeholder="Ventas" /></label>' +
      '<label class="tg-field">Clave (data-monitor)<input data-k="key" maxlength="40" value="' + esc(a.key) + '" placeholder="ventas" /></label>' +
      '<label class="tg-field tg-field--wide">Skill de esta área (Markdown) · se publica en tu landing como skills/' + esc(a.key || 'clave') + '.md al guardar' +
      '<textarea data-k="skillContent" rows="6" maxlength="20000" placeholder="# ' + esc(a.label || 'Área') + '&#10;&#10;Eres el asistente de …">' + esc(a.skillContent) + '</textarea></label>' +
      '<label class="tg-field tg-field--wide">URL del skill (https) · se llena sola al guardar, o pega tu propio .md<span class="tg-ared__url"><input data-k="skillUrl" value="' + esc(a.skillUrl) + '" placeholder="https://…/skills/ventas.md" />' +
      '<button type="button" class="tg-btn ghost sm" data-area-test="' + i + '">Probar</button></span></label>' +
      '<label class="tg-field tg-field--wide">Contexto<input data-k="context" maxlength="200" value="' + esc(a.context) + '" placeholder="Ej. landing de ventas" /></label>' +
      '</div><p class="tg-muted tg-ared__test" data-area-out="' + i + '">' + (a.skillUrl ? '' : (a.skillContent ? 'Skill escrito: se publica en tu landing al guardar.' : 'Sin skill: el área responde con el Skill base de onboarding.')) + '</p>' +
      '</div>'
    );
  }

  function areasEditorHtml(c) {
    return (
      '<div class="tg-ared tg-field--wide">' +
      baseOnboardingHtml(c, true) +
      '<div id="tg-m-areas">' + areasDraft.map(areaRowHtml).join('') + '</div>' +
      '<button type="button" class="tg-btn ghost sm" id="tg-m-add-area">+ Agregar área</button>' +
      '</div>'
    );
  }

  /* Lee los campos al borrador (conserva profile, que este editor no muestra). */
  function readAreasDraft() {
    var host = document.getElementById('tg-m-areas');
    if (!host) return areasDraft;
    Array.prototype.forEach.call(host.querySelectorAll('[data-area]'), function (row) {
      var i = Number(row.getAttribute('data-area'));
      var a = areasDraft[i] || {};
      ['label', 'key', 'skillUrl', 'context'].forEach(function (k) {
        var el = row.querySelector('[data-k="' + k + '"]');
        if (el) a[k] = String(el.value || '').trim();
      });
      var sk = row.querySelector('[data-k="skillContent"]');
      if (sk) a.skillContent = String(sk.value || '');
      var act = row.querySelector('[data-k="active"]');
      a.active = !act || act.checked;
      areasDraft[i] = a;
    });
    return areasDraft;
  }

  function renderAreasDraft() {
    var host = document.getElementById('tg-m-areas');
    if (host) host.innerHTML = areasDraft.map(areaRowHtml).join('');
  }

  function bindAreasEditor() {
    var add = document.getElementById('tg-m-add-area');
    var host = document.getElementById('tg-m-areas');
    if (!add || !host) return;
    add.addEventListener('click', function () {
      readAreasDraft();
      areasDraft.push({ key: '', label: '', skillUrl: '', context: '', active: true });
      renderAreasDraft();
    });
    host.addEventListener('click', function (ev) {
      var del = ev.target.closest('[data-area-del]');
      if (del) {
        readAreasDraft();
        areasDraft.splice(Number(del.getAttribute('data-area-del')), 1);
        renderAreasDraft();
        return;
      }
      var test = ev.target.closest('[data-area-test]');
      if (!test) return;
      var i = test.getAttribute('data-area-test');
      readAreasDraft();
      var out = host.querySelector('[data-area-out="' + i + '"]');
      var url = (areasDraft[Number(i)] || {}).skillUrl || '';
      if (out) out.textContent = 'Probando…';
      api('/public/portal/skill-test', { method: 'POST', body: { url: url } })
        .then(function (r) {
          if (!out) return;
          out.textContent = r && r.ok ? ('Skill OK · ' + (r.title || 'sin título') + ' · ' + r.chars + ' caracteres') : ('Skill con error: ' + ((r && r.error) || 'sin respuesta'));
        })
        .catch(function (e) { if (out) out.textContent = 'Skill con error: ' + ((e && e.message) || e); });
    });
  }

  /* Planes sin tablero MCP: sección propia para crear áreas y skills desde el panel. */
  function areasSectionHtml(c) {
    var list = (Array.isArray(c.areas) ? c.areas : []);
    var allowed = planOn('skill');
    var items = list.map(function (a) {
      return '<li><code>' + esc(a.key) + '</code> · ' + esc(a.label || a.key) + (a.active === false ? ' (apagada)' : '') + '</li>';
    }).join('');
    return (
      '<section class="tg-panel tg-board__areas">' +
      '<div class="tg-panel__head"><h3>Tus áreas</h3>' +
      (skillLocked()
        ? '<span class="tg-chip tg-chip--off">Skill fijo del plan Free</span>'
        : (allowed ? '<button type="button" class="tg-btn sm" id="tg-open-areas">Editar áreas</button>' : '<span class="tg-chip tg-chip--off">No incluido</span>')) +
      '</div>' +
      baseOnboardingHtml(c) +
      (items ? '<ul class="tg-ared__list">' + items + '</ul>' : (skillLocked() ? '' : '<p class="tg-muted">Aún no hay áreas: crea una para darle a otra landing su propio skill y su monitor.</p>')) +
      (skillLocked() ? upgradeHtml('skill') : (allowed ? '' : '<p class="tg-muted">Tu plan no incluye el Skill del agente.</p>')) +
      ((c.agentWidgets || []).length ? '<p><button type="button" class="tg-btn ghost sm" data-open="widgets">Scripts y enlaces de tus agentes</button></p>' : '') +
      '</section>'
    );
  }

  function fieldVal(id) {
    var n = document.getElementById(id);
    return n ? String(n.value || '').trim() : '';
  }

  function fieldChecked(id) {
    var n = document.getElementById(id);
    return !!(n && n.checked);
  }

  /*
   * Cuenta que gestiona el MCP: solo los servicios externos principales tienen cuenta propia editable
   * (la compartida de P2L o una que la empresa crea y contrata). Solo el correo, sin contraseña.
   * GitHub tiene su propia ventana. El resto usa la cuenta de la empresa (solo lectura).
   */
  /* Inventario de habilidades del agente (MCP Skill global): lo arma el back con lo que la empresa
   * adquirió. Solo lectura; las notas propias (JSON) se suman sin pisar lo del plan. */
  function inventoryHtml(c) {
    var list = (c && c.capabilityInventory && Array.isArray(c.capabilityInventory.capabilities)) ? c.capabilityInventory.capabilities : [];
    var items = list.map(function (it) {
      return '<li class="is-' + esc(it.source || 'plan') + '"><strong>' + esc(it.name || it.id) + '</strong><small>' +
        (it.source === 'empresa' ? 'nota de la empresa' : 'del plan') + '</small>' +
        (it.offer ? '<span>' + esc(it.offer) + '</span>' : '') +
        (it.link ? '<a href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer">' + esc(it.link) + '</a>' : '') + '</li>';
    }).join('');
    return (
      '<section class="tg-inventory tg-field--wide"><header class="tg-inventory__head"><strong>Inventario de habilidades del agente</strong>' +
      '<span class="tg-inventory__tag">MCP Skill global · se genera solo</span></header>' +
      '<p class="tg-muted">Lo que tus agentes saben que pueden hacer, armado con lo que tu empresa adquirió en el plan. Lo leen todos los agentes junto al skill de su área.</p>' +
      (items ? '<ul class="tg-inventory__list">' + items + '</ul>' : '<p class="tg-muted">Aún vacío: configura WhatsApp, Dropbox u otra habilidad de tu plan.</p>') +
      '<details class="tg-inventory__notes"><summary>Notas propias (opcional): productos o servicios que el agente debe conocer</summary>' +
      '<textarea id="tg-m-caps" class="tg-skill-area" rows="8"></textarea></details></section>'
    );
  }

  var EXTERNAL_ACCOUNT_KINDS = ['groq', 'dropbox', 'whatsapp', 'atlas', 'geoapify'];
  function noServiceAccount(kind) {
    return EXTERNAL_ACCOUNT_KINDS.indexOf(kind) < 0;
  }

  function accountFields(kind) {
    if (kind === 'plans' || kind === 'cad' || kind === 'skill' || kind === 'chat' || kind === 'areas' || kind === 'analytics' || kind === 'widgets' || isAssetKind(kind)) {
      return '';
    }
    if (noServiceAccount(kind)) {
      var admin = (state.company && state.company.adminEmail) || '';
      return (
        '<label class="tg-field">Cuenta de la empresa' +
        '<input disabled value="' + esc(admin) + '" /></label>'
      );
    }
    return (
      '<label class="tg-field tg-field--wide">Correo de la cuenta de tu empresa' +
      '<input id="tg-m-email" type="email" autocomplete="off" placeholder="cuenta@tuempresa.com" value="' + esc(((state.company || {}).agentTech || {})[kind + 'AccountEmail']) + '" /></label>'
    );
  }

  /* Agente de documentos por WhatsApp: lo asigna el cluster; la empresa conecta aquí su Dropbox. */
  function documentsStateText(c) {
    var d = (c.components && c.components.documents) || {};
    if (!d.enabled) return 'Agente de documentos por WhatsApp: sin activar. Pídelo a Soporte P2L.';
    if (d.destination === 'medusa') return 'Agente de documentos por WhatsApp: activo. Guarda en el Dropbox de tu libro contable (apartado Blockchain).';
    return d.ready
      ? 'Agente de documentos por WhatsApp: activo. Guarda en tu Dropbox.'
      : 'Agente de documentos por WhatsApp: asignado. Conecta tu Dropbox para empezar a recibir archivos.';
  }

  /* Los mismos pasos de la ventana Dropbox del dashboard del cluster. Abierta mientras falte conectar. */
  function dropboxGuideHtml(c) {
    var d = (c.components && c.components.documents) || {};
    var pending = !(c.agentTech || {}).hasDropboxRefreshToken && d.destination !== 'medusa';
    var link = function (url, text) {
      return '<a class="tg-ext-link" href="' + url + '" target="_blank" rel="noopener">' + text + ' ↗</a>';
    };
    return (
      '<details class="tg-dbx-guide tg-field--wide"' + (pending ? ' open' : '') + '>' +
      '<summary>Cómo conectar tu Dropbox, paso a paso (una sola vez)</summary>' +
      '<ol>' +
      '<li><strong>Crea la app.</strong> Entra con la cuenta de Dropbox de tu empresa, elige <em>Scoped access</em>, luego <em>App folder</em>, ' +
      'y ponle un nombre, por ejemplo «Nitro ' + esc(c.name) + '». ' + link('https://www.dropbox.com/developers/apps/create', 'Crear app') + '</li>' +
      '<li><strong>Activa los permisos.</strong> En la pestaña <em>Permissions</em> marca <code>files.content.write</code> y <code>sharing.write</code>, ' +
      'y pulsa <em>Submit</em>. Hazlo antes de autorizar; si no, tendrás que autorizar otra vez.</li>' +
      '<li><strong>Copia las claves.</strong> En la pestaña <em>Settings</em> copia <em>App key</em> y <em>App secret</em> (pulsa <em>Show</em>) y pégalas abajo. ' +
      link('https://www.dropbox.com/developers/apps', 'Ver mis apps') + '</li>' +
      '<li><strong>Autoriza.</strong> Pulsa <em>Autorizar en Dropbox</em> y acepta. Dropbox te muestra un código.</li>' +
      '<li><strong>Conecta.</strong> Pega el código abajo y pulsa <em>Conectar</em>. El código sirve una sola vez y vence en pocos minutos.</li>' +
      '<li><strong>Comprueba.</strong> Vuelve a abrir esta ventana y pulsa <em>Probar conexión</em>.</li>' +
      '</ol>' +
      '<p class="tg-muted">No uses «Generate access token» de Dropbox: ese acceso vence en unas horas. ' +
      'Si Dropbox dice que la app llegó a su límite de usuarios, créala con la misma cuenta con la que autorizas.</p>' +
      '</details>'
    );
  }

  function bindDropboxModal() {
    var auth = document.getElementById('tg-m-dbx-auth');
    var connect = document.getElementById('tg-m-dbx-connect');
    if (!auth || !connect) return;
    auth.addEventListener('click', function () {
      var key = fieldVal('tg-m-dbx-key');
      if (!key) return flash('err', 'Escribe primero la App key.');
      window.open('https://www.dropbox.com/oauth2/authorize?client_id=' + encodeURIComponent(key) + '&response_type=code&token_access_type=offline', '_blank', 'noopener');
    });
    connect.addEventListener('click', function () {
      connect.disabled = true;
      api('/public/portal/dropbox/connect', {
        method: 'POST',
        body: {
          code: fieldVal('tg-m-dbx-code'),
          dropboxAppKey: fieldVal('tg-m-dbx-key'),
          dropboxAppSecret: fieldVal('tg-m-dbx-secret'),
          dropboxAppFolder: fieldVal('tg-m-dbx-folder')
        }
      }).then(function (out) {
        if (out.company) state.company = out.company;
        closeToolModal();
        renderPanel();
        flash('note', 'Tu Dropbox quedó conectado.');
      }).catch(function (e) {
        connect.disabled = false;
        onError(e);
      });
    });
    api('/public/portal/documents').then(function (out) {
      var host = document.getElementById('tg-m-documents');
      var rows = (out && out.documents) || [];
      if (!host || !rows.length) return;
      host.innerHTML = '<strong>Últimos documentos recibidos</strong><ul>' + rows.map(function (d) {
        return '<li title="' + esc(d.path) + '">' + esc(d.name) + ' · ' + esc(d.from) + ' · ' + esc(formatWhen(d.at)) + ' · ' +
          (d.status === 'saved' ? 'guardado' : d.status === 'failed' ? 'falló' : 'guardando') + '</li>';
      }).join('') + '</ul>';
    }).catch(function () { /* sin lista: el resto del modal sigue sirviendo */ });
  }

  function modalInner(kind, c) {
    var at = c.agentTech || {};
    if (kind === 'groq') {
      return (
        connectionCallout('ia') +
        '<p class="tg-muted tg-field--wide">Crea la clave con la cuenta de Groq de tu empresa. <a class="tg-ext-link" href="https://console.groq.com/keys" target="_blank" rel="noopener">Crear clave en Groq ↗</a></p>' +
        accountFields(kind) +
        '<label class="tg-field tg-field--wide">Clave de Groq (API key)<input id="tg-m-groq-key" type="password" autocomplete="new-password" placeholder="' + esc(at.hasGroqKey ? '•••••••• guardada' : 'gsk_…') + '" /></label>' +
        '<details class="tg-field--wide tg-advanced"><summary>Ajustes avanzados</summary><div class="tg-plan-fields--modal">' +
        '<label class="tg-field tg-field--wide">Servidor (GROQ_ENDPOINT)<input id="tg-m-groq-ep" placeholder="https://api.groq.com/openai/v1" value="' + esc(at.groqEndpoint) + '" /></label>' +
        '<label class="tg-field">Modelo<input id="tg-m-groq-model" placeholder="El recomendado" value="' + esc(at.groqModel) + '" /></label>' +
        '<label class="tg-field">Razonamiento<input id="tg-m-groq-effort" placeholder="low" value="' + esc(at.groqReasoningEffort) + '" /></label>' +
        '<label class="tg-field">Peticiones por minuto<input id="tg-m-groq-rpm" type="number" min="0" value="' + esc(at.groqRpmLimit || '') + '" /></label>' +
        '<label class="tg-field">Tokens por minuto<input id="tg-m-groq-tpm" type="number" min="0" value="' + esc(at.groqTpmLimit || '') + '" /></label>' +
        '<label class="tg-field">Respuestas por día<input id="tg-m-groq-dreq" type="number" min="0" value="' + esc(at.groqDailyRequestLimit || '') + '" /></label>' +
        '<label class="tg-field">Tokens por día<input id="tg-m-groq-dtok" type="number" min="0" value="' + esc(at.groqDailyTokenLimit || '') + '" /></label>' +
        '<label class="tg-check tg-field--wide"><input id="tg-m-groq-tls" type="checkbox"' + (at.groqInsecureTls ? ' checked' : '') + ' /> Aceptar certificados no verificados (solo servidores propios)</label>' +
        '</div></details>'
      );
    }
    if (kind === 'dropbox') {
      var dbx = resourceState('dropbox');
      return (
        connectionCallout('dropbox') +
        accountFields(kind) +
        (dbx === 'own' ? '<p class="tg-muted tg-field--wide">' + esc(documentsStateText(c)) + '</p>' : '') +
        dropboxGuideHtml(c) +
        '<label class="tg-field">App key<input id="tg-m-dbx-key" value="' + esc(at.dropboxAppKey) + '" placeholder="Paso 3 · Settings › App key" /></label>' +
        '<label class="tg-field">App secret<input id="tg-m-dbx-secret" type="password" autocomplete="off" placeholder="' + esc(at.hasDropboxAppSecret ? 'App secret · ••••' : 'Paso 3 · Settings › App secret › Show') + '" /></label>' +
        '<label class="tg-field">Código de Dropbox<input id="tg-m-dbx-code" autocomplete="off" placeholder="Paso 5 · código de un solo uso" /></label>' +
        '<div class="tg-field tg-dbx-actions"><button type="button" class="tg-btn ghost sm" id="tg-m-dbx-auth">Autorizar en Dropbox ↗</button>' +
        '<button type="button" class="tg-btn sm" id="tg-m-dbx-connect">Conectar</button></div>' +
        '<label class="tg-field">Carpeta (opcional)<input id="tg-m-dbx-folder" value="' + esc(at.dropboxAppFolder) + '" placeholder="NitroCluster" /></label>' +
        '<label class="tg-field">Refresh token (lo guarda «Conectar»)<input id="tg-m-dbx-refresh" type="password" autocomplete="off" placeholder="' + esc(at.hasDropboxRefreshToken ? 'Refresh token · ••••' : 'Déjalo vacío') + '" /></label>' +
        '<div id="tg-m-documents" class="tg-field--wide"></div>'
      );
    }
    if (kind === 'atlas') {
      return (
        accountFields(kind) +
        '<a class="tg-ext-link" href="https://account.mongodb.com/account/login" target="_blank" rel="noopener">Abrir MongoDB Atlas</a>' +
        '<p class="tg-muted tg-field--wide">Si lo dejas vacío, tus conversaciones se guardan en la base incluida en tu plan.</p>' +
        '<label class="tg-field tg-field--wide">URL de Mongo Atlas<input id="tg-m-mongo" type="password" placeholder="' + esc(c.hasDataMongo ? 'mongodb · ••••' : 'mongodb+srv://…') + '" /></label>' +
        (c.hasDataMongo ? '<label class="tg-check tg-field--wide"><input id="tg-m-mongo-clear" type="checkbox" /> Quitar la URL y volver a la base incluida</label>' : '')
      );
    }
    if (kind === 'geoapify') {
      var geo = (c.components && c.components.geoapify) || {};
      return (
        connectionCallout('geoapify') +
        '<ol class="tg-steps tg-field--wide"><li>Crea una cuenta de Geoapify con el correo de tu empresa. <a class="tg-ext-link" href="https://myprojects.geoapify.com/" target="_blank" rel="noopener">Abrir Geoapify ↗</a></li>' +
        '<li>Crea un proyecto y copia su API key.</li><li>Pégala aquí y guarda.</li></ol>' +
        accountFields(kind) +
        '<label class="tg-check tg-field--wide"><input id="tg-m-geo-on" type="checkbox"' + (geo.enabled || !geo.hasKey ? ' checked' : '') + ' /> Usar los mapas con la clave de tu empresa</label>' +
        '<label class="tg-field tg-field--wide">API key<input id="tg-m-geo-key" type="password" placeholder="' + esc(geo.hasKey ? 'Geoapify · ••••' : 'API key') + '" /></label>'
      );
    }
    if (kind === 'skill' && skillLocked()) {
      return (
        upgradeHtml('skill') +
        '<label class="tg-field tg-field--wide">Skill base del plan<textarea id="tg-m-skill" class="tg-skill-area" readonly></textarea></label>'
      );
    }
    if (kind === 'skill') {
      return (
        '<p class="tg-muted tg-field--wide">Lo que tu agente sabe de tu negocio: qué ofreces, precios, horarios y cómo atender.</p>' +
        '<label class="tg-field tg-field--wide">Skill<textarea id="tg-m-skill" class="tg-skill-area"></textarea></label>' +
        '<p class="tg-muted tg-field--wide"><button type="button" class="tg-btn ghost sm" id="tg-m-skill-base" style="display:none">Usar el skill base</button> En el skill base, reemplaza cada «[pon aquí …]» con lo tuyo. Lo que dejes sin llenar no lo lee el agente.</p>' +
        inventoryHtml(state.company)
      );
    }
    if (kind === 'chat') {
      var rows = (state.conversations || []).map(function (t) {
        return '<li>' + esc(t.label || ('+' + t.waFrom)) + ' · ' + esc(t.preview || '—') + '</li>';
      }).join('');
      return '<p class="tg-muted tg-field--wide">Las conversaciones ya viven en el panel.</p>' +
        (rows ? '<ul class="tg-field--wide">' + rows + '</ul>' : '<p class="tg-muted tg-field--wide">Sin hilos todavía.</p>');
    }
    if (kind === 'mobility') {
      var m = (c.components && c.components.mobility) || {};
      return (
        '<label class="tg-check tg-field--wide"><input id="tg-m-mob-on" type="checkbox"' + (m.enabled ? ' checked' : '') + ' /> Pedir ubicación y viaje por WhatsApp</label>' +
        '<label class="tg-field tg-field--wide">URL que el agente entrega<input id="tg-m-mob-req" value="' + esc(m.requestUrl) + '" /></label>' +
        '<label class="tg-field tg-field--wide">White label pasajero/conductor<input id="tg-m-mob-pass" value="' + esc(m.passengerWhiteLabelUrl) + '" /></label>' +
        '<label class="tg-field tg-field--wide">White label panel empresa<input id="tg-m-mob-co" value="' + esc(m.companyPanelWhiteLabelUrl) + '" /></label>'
      );
    }
    if (kind === 'cad') {
      var cad = (c.components && c.components.cad) || {};
      var types = cad.types || [];
      return (
        accountFields(kind) +
        '<label class="tg-check tg-field--wide"><input id="tg-m-cad-on" type="checkbox"' + (cad.enabled ? ' checked' : '') + ' /> Recibir tipos de solicitud en el panel CAD</label>' +
        '<label class="tg-field tg-field--wide">URL del panel<input id="tg-m-cad-url" value="' + esc(cad.panelUrl) + '" /></label>' +
        '<label class="tg-check"><input id="tg-m-cad-panico" type="checkbox"' + (types.indexOf('panico') >= 0 ? ' checked' : '') + ' /> Pánico</label>' +
        '<label class="tg-check"><input id="tg-m-cad-dom" type="checkbox"' + (types.indexOf('domicilio') >= 0 ? ' checked' : '') + ' /> Domicilio</label>'
      );
    }
    if (kind === 'plans') {
      var plans = Array.isArray(c.landingPlans) ? c.landingPlans : [];
      var rowsHtml = plans.map(function (p, i) {
        return '<div class="tg-field--wide" data-plan="' + i + '">' +
          '<input data-k="name" value="' + esc(p.name) + '" placeholder="Nombre" />' +
          '<input data-k="priceCop" type="number" value="' + esc(p.priceCop || 0) + '" placeholder="Precio COP" />' +
          '<input data-k="seats" value="' + esc(p.seats) + '" placeholder="Cupos" />' +
          '<input data-k="text" value="' + esc(p.text) + '" placeholder="Texto" />' +
          '<label class="tg-check"><input data-k="active" type="checkbox"' + (p.active ? ' checked' : '') + ' /> Activo</label>' +
          '</div>';
      }).join('');
      return (
        accountFields(kind) +
        '<p class="tg-muted tg-field--wide">Los planes que ven tus clientes en tu landing.</p>' +
        '<label class="tg-field tg-field--wide">Landing URL<input id="tg-m-landing-url" value="' + esc(c.landingUrl) + '" placeholder="https://…" /></label>' +
        '<div id="tg-m-plans">' + rowsHtml + '</div>' +
        '<button type="button" class="tg-btn ghost sm" id="tg-m-add-plan">Agregar plan</button>'
      );
    }
    if (kind === 'devopsChat') {
      return '<p class="tg-muted tg-field--wide">Incluido en Enterprise. El chat de soporte del panel se puede usar.</p>';
    }
    if (kind === 'github') {
      var gh = resourceState('github');
      var ghp = c.panelGithub || {};
      return (
        '<div class="tg-callout tg-field--wide is-' + (gh === 'own' ? 'on' : gh === 'shared' ? 'p2l' : gh === 'expired' ? 'err' : 'todo') + '"><strong>' +
        (gh === 'own' ? 'Tu panel se publica en el GitHub de tu empresa' : gh === 'shared' ? 'P2L publica tu panel en su GitHub' + (servicePlan().until ? ' hasta el ' + esc(longDate(servicePlan().until)) : '') : gh === 'expired' ? 'Terminaron los días con el GitHub de P2L' : 'Falta tu repositorio') + '</strong><p>' +
        (gh === 'own' ? (ghp.publishedAt ? 'Última publicación: ' + esc(formatWhen(ghp.publishedAt)) + '.' : 'Aún sin publicar.')
          : (gh === 'expired' ? 'Tu panel sigue publicado. ' : '') + 'Al guardar, el panel se publica en tu repositorio y cambia de dirección: allí entras con la misma clave de empresa.') + '</p></div>' +
        '<ol class="tg-steps tg-field--wide"><li>Con la cuenta de GitHub de tu empresa, crea un repositorio público y vacío. <a class="tg-ext-link" href="https://github.com/new" target="_blank" rel="noopener">Crear repositorio ↗</a></li>' +
        '<li>Crea un token con el permiso <code>repo</code>. <a class="tg-ext-link" href="https://github.com/settings/tokens/new?scopes=repo&description=Nitro%20Cluster" target="_blank" rel="noopener">Crear token ↗</a></li>' +
        '<li>Pega los dos aquí y guarda.</li></ol>' +
        '<label class="tg-field">Repositorio<input id="tg-m-gh-repo" autocomplete="off" value="' + esc(ghp.repo ? 'https://github.com/' + ghp.owner + '/' + ghp.repo : '') + '" placeholder="https://github.com/tu-empresa/panel" /></label>' +
        '<label class="tg-field">Token de GitHub<input id="tg-m-gh-pat" type="password" autocomplete="new-password" placeholder="' + (ghp.hasPat ? '•••••••• guardado' : 'ghp_…') + '" /></label>'
      );
    }
    if (kind === 'areas' && skillLocked()) {
      return baseOnboardingHtml(c, true) + upgradeHtml('skill') +
        '<label class="tg-field tg-field--wide">Skill base del plan<textarea class="tg-skill-area" readonly>' +
        esc((c.skills && c.skills[0] && c.skills[0].content) || '') + '</textarea></label>';
    }
    if (kind === 'areas') {
      if (!planOn('skill')) {
        return baseOnboardingHtml(c, true) + '<p class="tg-muted tg-field--wide">Tu plan no incluye el Skill del agente: las áreas se activan con un plan que lo incluya.</p>';
      }
      return (
        '<p class="tg-muted tg-field--wide">Cada área elige el skill según la landing que escribe al WhatsApp (marca + área → skill · script p2l-wa con <code>data-monitor="clave"</code>).</p>' +
        areasEditorHtml(c) +
        cobrowseGuideHtml(c)
      );
    }
    if (kind === 'widgets') return widgetsHtml(c);
    if (kind === 'coachMonitor') {
      return '<p class="tg-muted tg-field--wide">Disponible en el plan Enterprise.</p>';
    }
    if (kind === 'landing') {
      var land = sanitizePanelUrl(c.landingUrl);
      return (
        '<p class="tg-muted tg-field--wide">Landing de la empresa publicada en GitHub Pages. Los planes de la landing se editan en la card «Panel de empresa».</p>' +
        (land ? '<a class="tg-ext-link" href="' + esc(land) + '" target="_blank" rel="noopener noreferrer">Abrir landing →</a>' : '<p class="tg-muted tg-field--wide">Sin URL de landing.</p>')
      );
    }
    if (kind === 'analytics') {
      return (
        '<p class="tg-muted tg-field--wide">El botón p2l-wa.js de tus páginas reporta visitas y presencia en vivo. Vacío = usar la landing de GitHub.</p>' +
        '<label class="tg-field tg-field--wide">URL que se monitorea (https)<input id="tg-m-monitor-url" value="' + esc(c.monitorUrl) + '" placeholder="https://…" /></label>'
      );
    }
    if (isAssetKind(kind)) {
      var aid = assetIdOf(kind);
      var asset = assetById(aid);
      var row = assetRowOf(c, aid);
      var url = sanitizePanelUrl(row && row.url) || (WHITE_LABEL_BASE + asset.path);
      return (
        '<p class="tg-muted tg-field--wide">' + esc(asset.label) + ' · ' + esc(asset.hint) + (row ? '. Encendido en tu empresa.' : '. Tu plan lo incluye.') + '</p>' +
        '<label class="tg-field tg-field--wide">URL del panel (https)<input id="tg-m-asset-url" value="' + esc(url) + '" /></label>' +
        (row
          ? '<label class="tg-check tg-field--wide"><input id="tg-m-asset-keep" type="checkbox" checked /> Mantener este panel contratado</label>'
          : '<label class="tg-asset-toggle is-in-plan tg-field--wide"><input id="tg-m-asset-keep" type="checkbox" /> <span>Encender panel de esta habilidad disponible en el plan actual</span></label>') +
        '<div class="tg-asset-actions tg-field--wide">' +
        '<a class="tg-ext-link" id="tg-m-asset-open" href="' + esc(assetPanelUrl(url, c.id, aid)) + '" target="_blank" rel="noopener noreferrer">Abrir panel →</a>' +
        '<button type="button" class="tg-btn ghost sm" id="tg-m-asset-preview">Vista previa embebida</button></div>' +
        '<div id="tg-m-asset-frame" class="tg-field--wide"></div>' +
        (aid === 'studyGroups' && row ? '<div id="tg-m-study-room" class="tg-study-room tg-field--wide"><p class="tg-muted">Cargando tu salón…</p></div>' : '')
      );
    }
    return '';
  }

  var MODAL_TITLES = {
    widgets: 'Scripts y enlaces de tus agentes',
    groq: 'Inteligencia artificial',
    dropbox: 'Dropbox',
    atlas: 'Base de datos',
    geoapify: 'Mapas · Geoapify',
    plans: 'Planes de tu landing',
    skill: 'Skill del agente',
    chat: 'Conversaciones',
    mobility: 'Movilidad',
    cad: 'Alertas CAD',
    devopsChat: 'Soporte P2L',
    github: 'GitHub',
    areas: 'Áreas y skills',
    coachMonitor: 'Entrevistas con coach',
    landing: 'Landing',
    analytics: 'Página que se monitorea'
  };

  /* Un script por agente contratado y por área: la empresa copia el que quiera y lo pega en su HTML. */
  function agentLink(w) {
    /* Sin cuenta propia el servidor no manda el número: el enlace usa el público de P2L, el mismo de p2l-wa.js. */
    var phone = String((state.connection && state.connection.displayPhone) || '573237804250').replace(/\D/g, '');
    return 'https://wa.me/' + phone + '?text=' + encodeURIComponent(w.message);
  }

  function widgetsHtml(c) {
    return '<p class="tg-muted tg-field--wide">Pega el script en tu página, antes de <code>&lt;/body&gt;</code>, y ahí responde ese agente con su propio skill. El enlace abre el mismo agente sin página: sirve para un QR, redes o correo.</p>' +
      (c.agentWidgets || []).map(function (w, i) {
        return '<div class="tg-field--wide"><strong>' + esc(w.name) + '</strong> <span class="tg-muted">' + esc(w.note) + '</span>' +
          '<label class="tg-field"><input readonly value="' + esc(w.snippet) + '" /></label>' +
          '<button type="button" class="tg-btn ghost sm" id="tg-m-widget-' + i + '">Copiar script</button> ' +
          '<button type="button" class="tg-btn ghost sm" id="tg-m-wlink-' + i + '">Copiar enlace</button></div>';
      }).join('');
  }

  function modalTitleOf(kind) {
    if (isAssetKind(kind)) return assetById(assetIdOf(kind)).label + ' · Panel traspilado';
    return MODAL_TITLES[kind] || '';
  }

  function closeToolModal() {
    modalKind = '';
    var node = document.getElementById('tg-tool-modal');
    if (node) node.remove();
  }

  function openToolModal(kind) {
    var c = state.company || {};
    var conn = state.connection || {};
    if (kind === 'whatsapp') return showPane('whatsapp');
    if (!modalTitleOf(kind)) return;
    closeToolModal();
    modalKind = kind;
    if (kind === 'areas') {
      areasDraft = (Array.isArray(c.areas) ? c.areas : []).map(function (a) {
        return { key: a.key || '', label: a.label || '', profile: a.profile, skillUrl: a.skillUrl || '', skillContent: a.skillContent || '', context: a.context || '', active: a.active !== false };
      });
    }
    var wrap = document.createElement('div');
    wrap.id = 'tg-tool-modal';
    wrap.className = 'tg-modal';
    wrap.innerHTML =
      '<div class="tg-modal__card" role="dialog" aria-modal="true">' +
      '<div class="tg-modal__head"><div class="tg-modal__head-main">' +
      '<span class="tg-modal__logo">' + (LOGO[kind] || LOGO.p2l) + '</span>' +
      '<div><p class="tg-modal__company">Empresa: <strong>' + esc(c.name) + '</strong></p>' +
      '<h3>' + esc(modalTitleOf(kind)) +
      '</h3></div></div>' +
      '<button type="button" class="tg-btn ghost sm" id="tg-m-close">Cerrar</button></div>' +
      '<p class="tg-hidden" id="tg-m-msg" role="alert"></p>' +
      '<div class="tg-plan-fields--modal">' + modalInner(kind, c) + '</div>' +
      '<div class="tg-modal__foot">' +
      (kind === 'dropbox' ? '<button type="button" class="tg-btn ghost sm" id="tg-m-test-dbx">Probar conexión</button>' : '') +
      (kind === 'chat' || kind === 'devopsChat' || kind === 'widgets' || (kind === 'areas' && !planOn('skill')) || kind === 'coachMonitor' || kind === 'landing' ||
        ((kind === 'areas' || kind === 'skill') && skillLocked())
        ? ''
        : '<button type="button" class="tg-btn sm" id="tg-m-save">Guardar</button>') +
      '</div></div>';
    wrap.addEventListener('click', function (ev) {
      if (ev.target === wrap) closeToolModal();
    });
    document.body.appendChild(wrap);
    if (kind === 'skill') {
      var skillEl = document.getElementById('tg-m-skill');
      if (skillEl) skillEl.value = (c.skills && c.skills[0] && c.skills[0].content) || '';
      var baseBtn = document.getElementById('tg-m-skill-base');
      if (baseBtn && skillEl && !skillEl.value.trim() && c.skillTemplate) {
        baseBtn.style.display = '';
        baseBtn.addEventListener('click', function () { skillEl.value = c.skillTemplate; baseBtn.style.display = 'none'; });
      }
    }
    if (kind === 'skill') {
      var capsEl = document.getElementById('tg-m-caps');
      if (capsEl) {
        capsEl.value = JSON.stringify(
          c.productCapabilities && typeof c.productCapabilities === 'object'
            ? c.productCapabilities
            : { capabilities: [] },
          null,
          2
        );
      }
    }
    document.getElementById('tg-m-close').addEventListener('click', closeToolModal);
    var saveBtn = document.getElementById('tg-m-save');
    if (saveBtn) saveBtn.addEventListener('click', function () { saveToolModal(false); });
    var testBtn = document.getElementById('tg-m-test-dbx');
    if (testBtn) testBtn.addEventListener('click', testDropboxModal);
    if (kind === 'dropbox') bindDropboxModal();
    bindModalCopies();
    if (kind === 'areas') bindAreasEditor();
    bindAssetPreview();
    bindStudyRoom();
    var addPlan = document.getElementById('tg-m-add-plan');
    if (addPlan) {
      addPlan.addEventListener('click', function () {
        var host = document.getElementById('tg-m-plans');
        if (!host) return;
        var i = host.children.length;
        var row = document.createElement('div');
        row.className = 'tg-field--wide';
        row.setAttribute('data-plan', String(i));
        row.innerHTML = '<input data-k="name" placeholder="Nombre" /><input data-k="priceCop" type="number" placeholder="Precio COP" /><input data-k="seats" placeholder="Cupos" /><input data-k="text" placeholder="Texto" /><label class="tg-check"><input data-k="active" type="checkbox" /> Activo</label>';
        host.appendChild(row);
      });
    }
  }

  /* Salón de la empresa (habilidad «Mesas de estudio»): link fijo de su mesa y quién está dentro.
   * Sondea cada 4 s mientras el modal siga abierto. */
  var studyRoomTimer = null;
  function renderStudyRoom(host, r) {
    var share = 'https://wa.me/?text=' + encodeURIComponent('Únete a mi mesa de estudio para practicar el examen de ingreso: ' + r.url);
    var people = (r.people || []).map(function (p) {
      return '<li class="' + (p.online ? 'is-on' : '') + '"><span class="tg-study-room__dot"></span>' + esc(p.name) +
        (p.moderator ? ' <small>· modera</small>' : '') + (p.inGame ? ' <small>· en juego · ' + esc(p.score) + ' pts</small>' : '') +
        (p.online ? '' : ' <small>· salió</small>') + '</li>';
    }).join('');
    host.innerHTML =
      '<div class="tg-study-room__head"><strong>Tu salón de estudio</strong><span class="tg-study-room__live' + (r.online ? ' is-on' : '') + '">● ' +
      esc(r.online) + ' en línea · ' + esc(r.total) + ' han entrado</span></div>' +
      '<div class="tg-study-room__link"><code>' + esc(r.url) + '</code>' +
      '<button type="button" class="tg-btn ghost sm" id="tg-m-study-copy">Copiar link</button>' +
      '<a class="tg-btn sm tg-study-room__wa" href="' + esc(share) + '" target="_blank" rel="noopener noreferrer">Compartir por WhatsApp</a>' +
      '<a class="tg-ext-link" href="' + esc(r.url) + '" target="_blank" rel="noopener noreferrer">Entrar ↗</a></div>' +
      '<p class="tg-muted">Link fijo de tu empresa: no cambia aunque la mesa quede inactiva.</p>' +
      (people ? '<ul class="tg-study-room__people">' + people + '</ul>' : '<p class="tg-muted">Aún no ha entrado nadie. Comparte el link y aquí verás quién llega.</p>');
    var copy = document.getElementById('tg-m-study-copy');
    if (copy) {
      copy.addEventListener('click', function () {
        if (navigator.clipboard) navigator.clipboard.writeText(r.url).then(function () { copy.textContent = 'Copiado ✓'; });
      });
    }
  }
  function bindStudyRoom() {
    if (studyRoomTimer) clearInterval(studyRoomTimer);
    studyRoomTimer = null;
    if (!document.getElementById('tg-m-study-room')) return;
    function tick() {
      var host = document.getElementById('tg-m-study-room');
      if (!host) {
        clearInterval(studyRoomTimer);
        studyRoomTimer = null;
        return;
      }
      api('/public/portal/study-room')
        .then(function (r) { if (document.getElementById('tg-m-study-room')) renderStudyRoom(host, r); })
        .catch(function (e) { host.innerHTML = '<p class="tg-muted">' + esc((e && e.message) || 'No se pudo cargar el salón') + '</p>'; });
    }
    tick();
    studyRoomTimer = setInterval(tick, 4000);
  }

  /* Vista previa del panel traspilado en un iframe con sandbox (solo URLs https). */
  function bindAssetPreview() {
    var btn = document.getElementById('tg-m-asset-preview');
    var input = document.getElementById('tg-m-asset-url');
    var open = document.getElementById('tg-m-asset-open');
    var host = document.getElementById('tg-m-asset-frame');
    if (input && open) {
      input.addEventListener('input', function () {
        var u = assetPanelUrl(input.value, state.company && state.company.id, assetIdOf(modalKind));
        if (u) open.setAttribute('href', u);
      });
    }
    if (!btn || !host) return;
    btn.addEventListener('click', function () {
      if (host.firstChild) {
        host.innerHTML = '';
        btn.textContent = 'Vista previa embebida';
        return;
      }
      var u = assetPanelUrl(input && input.value, state.company && state.company.id, assetIdOf(modalKind));
      if (!u) return flash('err', 'La URL del panel debe empezar por https://');
      if (!isTrustedPanelHost(u)) return flash('err', 'La vista previa solo carga paneles de refactorii.com. Usa «Abrir panel».');
      var frame = document.createElement('iframe');
      frame.className = 'tg-asset-frame';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
      frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      frame.setAttribute('loading', 'lazy');
      frame.setAttribute('title', 'Vista previa del panel');
      frame.src = u;
      host.appendChild(frame);
      btn.textContent = 'Ocultar vista previa';
    });
  }

  function bindModalCopies() {
    function copy(id, text) {
      var btn = document.getElementById(id);
      if (!btn || !text || !navigator.clipboard) return;
      btn.addEventListener('click', function () {
        navigator.clipboard.writeText(text).then(function () {
          var label = btn.textContent;
          btn.textContent = 'Copiado ✓';
          setTimeout(function () { btn.textContent = label; }, 1600);
        });
      });
    }
    ((state.company && state.company.agentWidgets) || []).forEach(function (w, i) { copy('tg-m-widget-' + i, w.snippet); copy('tg-m-wlink-' + i, agentLink(w)); });
  }

  function saveAccountIfNeeded(kind) {
    if (noServiceAccount(kind)) {
      return Promise.resolve();
    }
    var email = fieldVal('tg-m-email');
    if (!email) return Promise.resolve();
    return api('/public/portal/section', {
      method: 'PUT',
      body: { section: 'serviceAccount', kind: kind, email: email }
    }).then(function (out) {
      if (out.company) state.company = out.company;
    });
  }

  function testDropboxModal() {
    saveToolModal(true).then(function () {
      return api('/public/portal/dropbox/test', { method: 'POST', body: {} });
    }).then(function (out) {
      var minutes = Math.round(Number((out && out.expiresIn) || 0) / 60);
      flash('note', 'Dropbox renovó el token (~' + minutes + ' min). Carpeta: ' + ((out && out.folder) || '—') + '.');
    }).catch(onError);
  }

  function saveToolModal(keepOpen) {
    var kind = modalKind;
    var c = state.company || {};
    var next;
    var saveBtn = document.getElementById('tg-m-save');
    var busy = function (on) { if (saveBtn) { saveBtn.disabled = on; saveBtn.textContent = on ? 'Guardando…' : 'Guardar'; } };
    if (kind === 'groq') {
      next = api('/public/portal/agent-tech', {
        method: 'PUT',
        body: {
          groqAccountEmail: fieldVal('tg-m-email'),
          groqKey: fieldVal('tg-m-groq-key'),
          groqEndpoint: fieldVal('tg-m-groq-ep'),
          groqModel: fieldVal('tg-m-groq-model'),
          groqReasoningEffort: fieldVal('tg-m-groq-effort'),
          groqRpmLimit: fieldVal('tg-m-groq-rpm'),
          groqTpmLimit: fieldVal('tg-m-groq-tpm'),
          groqDailyRequestLimit: fieldVal('tg-m-groq-dreq'),
          groqDailyTokenLimit: fieldVal('tg-m-groq-dtok'),
          groqInsecureTls: fieldChecked('tg-m-groq-tls')
        }
      });
    } else if (kind === 'dropbox') {
      next = api('/public/portal/dropbox', {
        method: 'PUT',
        body: {
          dropboxAccountEmail: fieldVal('tg-m-email'),
          dropboxAppKey: fieldVal('tg-m-dbx-key'),
          dropboxAppFolder: fieldVal('tg-m-dbx-folder'),
          dropboxAppSecret: fieldVal('tg-m-dbx-secret'),
          dropboxRefreshToken: fieldVal('tg-m-dbx-refresh')
        }
      });
    } else if (kind === 'github') {
      next = api('/public/portal/github', { method: 'PUT', body: { repoUrl: fieldVal('tg-m-gh-repo'), pat: fieldVal('tg-m-gh-pat') } });
    } else if (kind === 'atlas') {
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'atlas', mongoUri: fieldVal('tg-m-mongo'), clear: fieldChecked('tg-m-mongo-clear') }
      });
    } else if (kind === 'geoapify') {
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'geoapify', enabled: fieldChecked('tg-m-geo-on'), apiKey: fieldVal('tg-m-geo-key') }
      });
    } else if (kind === 'skill') {
      var parsed;
      try {
        parsed = JSON.parse((document.getElementById('tg-m-caps') || {}).value || '{"capabilities":[]}');
      } catch (e) {
        flash('err', 'Notas del inventario: JSON inválido');
        return Promise.reject(e);
      }
      var prevNotes = JSON.stringify((state.company && state.company.productCapabilities) || { capabilities: [] });
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'skill', content: (document.getElementById('tg-m-skill') || {}).value || '' }
      }).then(function (out) {
        if (JSON.stringify(parsed) === prevNotes) return out;
        return api('/public/portal/section', { method: 'PUT', body: { section: 'capabilities', productCapabilities: parsed } });
      });
    } else if (kind === 'mobility') {
      next = api('/public/portal/section', {
        method: 'PUT',
        body: {
          section: 'mobility',
          enabled: fieldChecked('tg-m-mob-on'),
          requestUrl: fieldVal('tg-m-mob-req'),
          passengerWhiteLabelUrl: fieldVal('tg-m-mob-pass'),
          companyPanelWhiteLabelUrl: fieldVal('tg-m-mob-co')
        }
      });
    } else if (kind === 'cad') {
      var types = [];
      if (fieldChecked('tg-m-cad-panico')) types.push('panico');
      if (fieldChecked('tg-m-cad-dom')) types.push('domicilio');
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'cad', enabled: fieldChecked('tg-m-cad-on'), panelUrl: fieldVal('tg-m-cad-url'), types: types }
      });
    } else if (kind === 'plans') {
      var planRows = [];
      var host = document.getElementById('tg-m-plans');
      if (host) {
        Array.prototype.forEach.call(host.children, function (row, i) {
          planRows.push({
            id: 'plan-' + (i + 1),
            name: (row.querySelector('[data-k="name"]') || {}).value || '',
            priceCop: Number((row.querySelector('[data-k="priceCop"]') || {}).value || 0),
            seats: (row.querySelector('[data-k="seats"]') || {}).value || '',
            text: (row.querySelector('[data-k="text"]') || {}).value || '',
            active: !!(row.querySelector('[data-k="active"]') || {}).checked
          });
        });
      }
      next = api('/public/portal/section', {
        method: 'PUT',
        body: { section: 'landingPlans', landingUrl: fieldVal('tg-m-landing-url'), landingPlans: planRows }
      });
    } else if (kind === 'areas') {
      var rowsAreas = readAreasDraft().map(function (a) {
        var out = { key: a.key || a.label, label: a.label, skillUrl: a.skillUrl, context: a.context, active: a.active !== false };
        if (a.profile) out.profile = a.profile;
        if (a.skillContent != null) out.skillContent = a.skillContent;
        return out;
      });
      if (rowsAreas.some(function (a) { return !String(a.key || '').trim(); })) {
        flash('err', 'Cada área necesita un nombre o una clave.');
        return Promise.resolve();
      }
      next = api('/public/portal/company', { method: 'PATCH', body: { areas: rowsAreas } });
    } else if (kind === 'analytics') {
      var mon = fieldVal('tg-m-monitor-url');
      if (mon && !sanitizePanelUrl(mon)) {
        flash('err', 'La URL de monitoreo debe empezar por https://');
        return Promise.resolve();
      }
      next = api('/public/portal/section', { method: 'PUT', body: { section: 'analytics', monitorUrl: mon } });
    } else if (isAssetKind(kind)) {
      var typed = fieldVal('tg-m-asset-url');
      var keep = fieldChecked('tg-m-asset-keep');
      if (keep && typed && !sanitizePanelUrl(typed)) {
        flash('err', 'La URL del panel debe empezar por https://');
        return Promise.resolve();
      }
      var rowsOut;
      try {
        rowsOut = mcpWithAsset(c, assetIdOf(kind), typed, keep);
      } catch (e) {
        flash('err', e.message);
        return Promise.resolve();
      }
      next = api('/public/portal/section', { method: 'PUT', body: { section: 'mcp', mcpServers: rowsOut } });
    } else {
      return Promise.resolve();
    }
    busy(true);
    return saveAccountIfNeeded(kind)
      .then(function () { return next; })
      .then(function (out) {
        if (out && out.company) state.company = out.company;
        if (out && out.connection) state.connection = out.connection;
        busy(false);
        if (keepOpen === true) return out;
        closeToolModal();
        afterSave(out || {});
        if (kind === 'github') flash('note', 'Tu panel se publicó en tu repositorio. En un par de minutos abre ' + ((out.company.panelGithub || {}).pagesUrl || 'su nueva dirección') + ' y entra con tu clave de empresa.');
        return out;
      })
      .catch(function (e) {
        busy(false);
        if (keepOpen === true) throw e;
        onError(e);
      });
  }


  /* ── En qué momento del plan está la empresa ─────────────────────────────
   * Lo decide el servidor (company.servicePlan). De lo que presta P2L solo llega que lo usa y hasta cuándo: ni datos
   * ni puntos. El webhook de refactorii tampoco llega nunca. */
  var RESOURCES = [
    { id: 'whatsapp', logo: 'whatsapp', name: 'WhatsApp', need: 'La cuenta de WhatsApp Business de tu empresa, en Meta.', cta: 'Poner mi WhatsApp',
      expired: 'Tu agente no está atendiendo. Pon la cuenta de tu empresa para volver a atender.' },
    { id: 'ia', logo: 'groq', open: 'groq', name: 'Inteligencia artificial', need: 'Una clave de Groq a nombre de tu empresa.', cta: 'Poner mi clave',
      expired: 'Tu agente responde sin IA. Pon la clave de Groq de tu empresa.' },
    { id: 'dropbox', logo: 'dropbox', open: 'dropbox', name: 'Dropbox', need: 'El Dropbox de tu empresa, para guardar los documentos.', cta: 'Poner mi Dropbox',
      expired: 'No se reciben documentos nuevos. Conecta el Dropbox de tu empresa.' },
    { id: 'geoapify', logo: 'geoapify', open: 'geoapify', name: 'Mapas · Geoapify', need: 'Una clave de Geoapify a nombre de tu empresa.', cta: 'Poner mis mapas',
      expired: 'El agente no puede buscar en el mapa. Pon la clave de tu empresa.' },
    { id: 'github', logo: 'github', open: 'github', name: 'GitHub', need: 'Un repositorio de tu empresa, donde se publica este panel.', cta: 'Poner mi GitHub',
      expired: 'Tu panel sigue publicado. Pásalo a un repositorio de tu empresa.' }
  ];

  function servicePlan() {
    return (state.company && state.company.servicePlan) || { stage: 'own', resources: {}, pending: [], day: 0, daysLeft: 0, totalDays: 30 };
  }
  function resourceState(id) {
    return servicePlan().resources[id] || 'own';
  }

  /* Lo que se dice en cada conexión: de quién son los datos que usa hoy, hasta cuándo y qué pasa después. */
  var SHARED_TEXT = {
    whatsapp: { name: 'WhatsApp', works: 'Tu agente ya atiende por WhatsApp.', after: 'deja de atender si no has puesto la cuenta de tu empresa', over: 'Tu agente no está atendiendo. Pon la cuenta de tu empresa para volver a atender.', missing: 'Pon los datos de tu cuenta de Meta para que tu agente empiece a atender.' },
    ia: { name: 'inteligencia artificial', works: 'Tu agente ya responde con IA.', after: 'responde sin IA si no has puesto la clave de tu empresa', over: 'Tu agente responde con el mensaje base, sin IA, hasta que pongas la clave de tu empresa.', missing: 'Tu agente responde con el mensaje base, sin IA, hasta que pongas la clave de tu empresa.' },
    dropbox: { name: 'Dropbox', works: 'Tus documentos se guardan en una carpeta solo de tu empresa, en el Dropbox de P2L.', after: 'no recibe documentos nuevos si no has conectado el Dropbox de tu empresa', over: 'Los documentos que ya enviaste siguen en tu Blockchain contable. Conecta el Dropbox de tu empresa para recibir nuevos.', missing: 'Conecta el Dropbox de tu empresa para recibir documentos.' },
    geoapify: { name: 'mapas', works: 'Tu agente ya puede buscar direcciones y rutas.', after: 'deja de buscar en el mapa si no has puesto la clave de tu empresa', over: 'Tu agente no puede buscar en el mapa. Pon la clave de Geoapify de tu empresa.', missing: 'Pon la clave de Geoapify de tu empresa para usar los mapas.' }
  };
  function connectionCallout(id) {
    var s = resourceState(id);
    var p = servicePlan();
    var t = SHARED_TEXT[id];
    if (s === 'own') return '';
    var title;
    var text;
    if (s === 'shared' && p.until) {
      title = 'Datos de conexión compartidos con P2L durante ' + p.totalDays + ' días · vas en el día ' + p.day;
      text = t.works + ' Usa la conexión de ' + t.name + ' de P2L; por eso sus datos no se muestran. El ' + longDate(p.until) + ' ' + t.after + '.';
    } else if (s === 'shared') {
      title = 'Datos de conexión compartidos con P2L';
      text = t.works + ' Usa la conexión de ' + t.name + ' de P2L, sin fecha de vencimiento; por eso sus datos no se muestran. Si quieres, pon los de tu empresa.';
    } else if (s === 'expired') {
      title = 'Terminaron los ' + p.totalDays + ' días con la conexión de P2L';
      text = t.over;
    } else {
      title = 'Falta la conexión de tu empresa';
      text = t.missing;
    }
    return '<div class="tg-callout tg-field--wide is-' + (s === 'shared' ? 'p2l' : s === 'expired' ? 'err' : 'todo') + '"><strong>' + esc(title) + '</strong><p>' + esc(text) + '</p></div>';
  }

  /* Desde el día 3 de la prueba, en todas las secciones: qué conexiones propias faltan y dónde se ponen. */
  function reminderHtml() {
    var p = servicePlan();
    if (!p.remind) return '';
    return '<section class="tg-callout is-todo tg-remind" aria-label="Conexiones por configurar"><strong>Configura las conexiones de tu empresa</strong>' +
      '<p>Vas en el día ' + p.day + ' de ' + p.totalDays + '. Las conexiones compartidas de P2L terminan el ' + esc(longDate(p.until)) + '. Falta la tuya de:</p>' +
      '<div class="tg-remind__list">' + RESOURCES.filter(function (r) { return p.pending.indexOf(r.id) >= 0; }).map(function (r) {
        return '<button type="button" class="tg-btn ghost sm" ' + (r.open ? 'data-open="' + r.open + '"' : 'data-pane="' + r.id + '"') + '>' + r.name + '</button>';
      }).join('') + '</div></section>';
  }
  function longDate(iso) {
    return iso ? new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  }
  function daysText(n) {
    return n === 1 ? '1 día' : n + ' días';
  }
  /* Texto corto del menú: siempre a la vista. */
  function stageShort() {
    var p = servicePlan();
    if (p.stage === 'free') return 'Gratuito · sin vencimiento';
    if (p.stage === 'trial') return 'Conexiones de P2L · día ' + p.day + ' de ' + p.totalDays;
    if (p.stage === 'expired') return 'Faltan tus conexiones';
    if (p.stage === 'included') return 'Con cuentas de P2L';
    return p.pending.length ? 'Faltan cuentas por conectar' : 'Con tus propias cuentas';
  }
  function resourceNote(id) {
    var p = servicePlan();
    var s = resourceState(id);
    if (s === 'shared') return p.until ? 'Compartido por P2L hasta el ' + longDate(p.until) : 'Compartido por P2L';
    if (s === 'expired') return 'Terminaron los ' + p.totalDays + ' días con P2L';
    return '';
  }

  function stageCardHtml() {
    var p = servicePlan();
    var names = { whatsapp: 'WhatsApp', ia: 'inteligencia artificial', dropbox: 'Dropbox', geoapify: 'mapas', github: 'GitHub' };
    var missing = p.pending.map(function (id) { return names[id]; }).join(', ').replace(/, ([^,]*)$/, ' y $1');
    var title;
    var text;
    if (p.stage === 'free') {
      title = 'Plan gratuito, sin vencimiento';
      text = 'WhatsApp, inteligencia artificial y publicación del panel van por cuenta de P2L. No tienes que configurar nada. Si quieres, puedes poner las cuentas de tu empresa.';
    } else if (p.stage === 'trial') {
      title = 'Conexiones de P2L compartidas: día ' + p.day + ' de ' + p.totalDays;
      text = (p.daysLeft === 1 ? 'Queda ' : 'Quedan ') + daysText(p.daysLeft) + '. En todos los planes, P2L te comparte sus conexiones durante ' + p.totalDays + ' días para que empieces sin configurar nada. Desde el ' + longDate(p.until) + ' necesitas las de tu empresa' + (missing ? ': falta ' + missing : '') + '. Sin WhatsApp propio, tu agente deja de atender.';
    } else if (p.stage === 'expired') {
      title = 'Terminaron tus ' + p.totalDays + ' días con las conexiones de P2L';
      text = (p.until ? 'Fue el ' + longDate(p.until) + '. ' : '') + 'Falta poner lo de tu empresa: ' + missing + '.';
    } else if (p.stage === 'included') {
      title = 'Tu empresa usa cuentas de P2L';
      text = 'Van incluidas y no tienen fecha de vencimiento. Puedes poner las tuyas cuando quieras.';
    } else {
      title = p.pending.length ? 'Faltan cuentas por conectar' : 'Tu empresa funciona con sus propias cuentas';
      text = p.pending.length ? 'Conecta ' + missing + ' para que todo quede a nombre de tu empresa.' : 'Todas las conexiones de tu plan están a nombre de tu empresa.';
    }
    var rows = RESOURCES.filter(function (r) { return p.resources[r.id]; }).map(function (r) {
      var s = resourceState(r.id);
      var pill = s === 'own' ? ['on', 'De tu empresa'] : s === 'shared' ? ['p2l', 'Compartido por P2L'] : s === 'expired' ? ['err', 'Vencido'] : ['todo', 'Por poner'];
      var note = s === 'own' ? 'Conectado con la cuenta de tu empresa.'
        : s === 'expired' ? r.expired
          : s === 'missing' || p.stage === 'trial' ? (s === 'shared' ? 'Después del ' + longDate(p.until) + ': ' + r.need.charAt(0).toLowerCase() + r.need.slice(1) : r.need)
            : 'No tienes que configurarlo.';
      return '<li><span class="tg-logo">' + LOGO[r.logo] + '</span><div><strong>' + r.name + '</strong><p>' + esc(note) + '</p></div>' +
        '<span class="tg-pill is-' + pill[0] + '">' + pill[1] + '</span>' +
        (p.stage === 'free' || s === 'own' || (p.stage === 'included' && s === 'shared') ? '' :
          '<button type="button" class="tg-btn ' + (s === 'shared' ? 'ghost ' : '') + 'sm" ' + (r.open ? 'data-open="' + r.open + '"' : 'data-pane="' + r.id + '"') + '>' + r.cta + '</button>') +
        '</li>';
    }).join('');
    var pct = Math.round((p.day / (p.totalDays || 30)) * 100);
    return '<section class="tg-stage is-' + p.stage + '" aria-label="Momento del plan">' +
      '<div class="tg-stage__head"><div><p class="tg-stage__plan">Plan ' + esc((state.company.planSpec && state.company.planSpec.name) || '') + ' · ' + capacityCount(state.company).acquired + ' habilidades</p>' +
      '<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p></div>' +
      (p.stage === 'free' ? '<a class="tg-btn ghost" href="https://www.refactorii.com/whatsapp-ia-bot/#planes" target="_blank" rel="noopener">Ver planes ↗</a>' : '') + '</div>' +
      (p.stage === 'trial' || p.stage === 'expired'
        ? '<div class="tg-stage__bar" role="progressbar" aria-label="Días de prueba usados" aria-valuemin="0" aria-valuemax="' + p.totalDays + '" aria-valuenow="' + p.day + '"><i style="width:' + pct + '%"></i></div>' : '') +
      '<ul class="tg-stage__rows">' + rows + '</ul></section>';
  }

  /* ── Mi servicio: conexiones, agentes y páginas, cada una con un solo estado ── */
  var STATES = [['on', 'Activos'], ['todo', 'Por configurar'], ['off', 'Apagados'], ['none', 'No incluidos']];
  var STATE_LABEL = { on: 'Activo', todo: 'Por configurar', off: 'Apagado', none: 'No incluido' };

  /* Conexión que puede ser de P2L o de la empresa. */
  function ownedConnection(id, kind, name, about, ownInfo, notice) {
    var s = resourceState(id);
    if (!planOn(kind)) return { kind: kind, name: name, about: about, state: 'none' };
    return {
      kind: kind, name: name, about: about,
      state: s === 'expired' || s === 'missing' ? 'todo' : 'on',
      notices: s === 'expired' || s === 'missing' ? [notice] : [],
      info: s === 'own' ? ownInfo : resourceNote(id)
    };
  }

  function serviceGroups(c, conn) {
    var at = c.agentTech || {};
    var comp = c.components || {};
    var docs = comp.documents || {};
    var areas = (Array.isArray(c.areas) ? c.areas : []).filter(function (a) { return a && a.key; });
    var skill = String((c.skills && c.skills[0] && c.skills[0].content) || '');
    var skillTodo = !skillLocked() && (!skill.trim() || /\[\s*pon aqu[ií]/i.test(skill));
    var usage = c.aiUsage || {};
    var widgets = c.agentWidgets || [];
    var hasAgent = function (id) { return widgets.some(function (w) { return w.agent === id; }); };
    var simple = function (kind, name, about, active, extra) {
      var card = { kind: kind, name: name, about: about, state: !planOn(kind) ? 'none' : active ? 'on' : 'off' };
      Object.keys(extra || {}).forEach(function (k) { card[k] = extra[k]; });
      return card;
    };
    var dropboxOn = Boolean(at.hasDropboxRefreshToken || docs.ready || resourceState('dropbox') === 'shared');
    var geo = comp.geoapify || {};
    var geoOn = geo.enabled || resourceState('geoapify') === 'shared';
    var inTrialRule = servicePlan().resources;

    var connections = [
      ownedConnection('whatsapp', 'whatsapp', 'WhatsApp', 'El número por donde atiende tu agente', conn.displayPhone || '', 'Falta tu cuenta de WhatsApp'),
      ownedConnection('ia', 'groq', 'Inteligencia artificial', 'Entiende al cliente y escribe las respuestas', at.groqAccountEmail || 'Clave de tu empresa', 'Falta tu clave de Groq'),
      ownedConnection('github', 'github', 'GitHub', 'Guarda y publica este panel', c.panelGithub && c.panelGithub.repo ? c.panelGithub.owner + '/' + c.panelGithub.repo : '', 'Falta tu repositorio'),
      inTrialRule.dropbox ? ownedConnection('dropbox', 'dropbox', 'Dropbox', 'Guarda los documentos que llegan por WhatsApp', 'Conectado', 'Falta tu Dropbox') : simple('dropbox', 'Dropbox', 'Guarda los documentos que llegan por WhatsApp', dropboxOn, { info: dropboxOn ? 'Conectado' : '' }),
      simple('atlas', 'Base de datos', 'Guarda tus conversaciones', true, { info: c.hasDataMongo ? 'Base propia' : planOn('atlas') ? 'Incluida en tu plan' : '' }),
      inTrialRule.geoapify ? ownedConnection('geoapify', 'geoapify', 'Mapas · Geoapify', 'Ubica direcciones y calcula rutas', geo.enabled ? 'Conectada' : 'Clave guardada, apagada', 'Falta tu clave de Geoapify') : simple('geoapify', 'Mapas · Geoapify', 'Ubica direcciones y calcula rutas', geo.enabled)
    ];
    if (!inTrialRule.dropbox && docs.enabled && planOn('dropbox') && !dropboxOn) { connections[3].state = 'todo'; connections[3].notices = ['Falta conectar tu Dropbox']; }
    if (skillLocked()) connections[4].open = '';
    if (conn.webhookSubscribed === false && resourceState('whatsapp') === 'own') {
      connections[0].state = 'todo';
      connections[0].notices = ['Falta conectar con Meta'];
    }
    connections[0].pane = 'whatsapp';

    /* Los conectores que un agente necesita y todavía no están. */
    var stateOf = {};
    connections.forEach(function (x) { stateOf[x.kind] = x.state; });
    var NEED = { whatsapp: 'WhatsApp', groq: 'IA', dropbox: 'Dropbox', atlas: 'Base de datos', geoapify: 'Mapas' };
    var maxAgents = c.planSpec && c.planSpec.maxAgents;
    var agent = function (id, kind, name, about, needs, parts, how) {
      var included = needs.every(function (n) { return planOn(n); }) && (id === 'atencion' || maxAgents == null || maxAgents > 0);
      var active = hasAgent(id);
      var notices = active ? needs.filter(function (n) { return stateOf[n] !== 'on'; }).map(function (n) { return 'Falta conectar ' + NEED[n]; }) : [];
      if (id === 'atencion' && active && skillTodo) notices.push('Falta completar el skill de tu negocio');
      return {
        kind: kind, agent: true, name: name, about: about, needs: needs, notices: notices,
        state: active ? (notices.length ? 'todo' : 'on') : included ? 'off' : 'none',
        info: active ? '' : included ? 'Pídelo a P2L para activarlo en tu empresa.' : 'Tu plan no lo incluye.',
        parts: active ? parts : [], how: active ? how : []
      };
    };
    var script = { open: 'widgets', name: 'Script y enlace', info: 'Para tu página, un QR o redes' };
    var agents = [
      agent('atencion', 'attention', 'Atención al usuario', 'Atiende los chats de WhatsApp con el skill de tu empresa', ['whatsapp', 'groq'], [
        { open: 'skill', name: 'Skill del agente', info: skillLocked() ? 'El del plan gratuito' : skillTodo ? 'Con espacios por llenar' : 'Escrito' },
        { pane: 'areas', name: 'Áreas y skills', info: areas.length ? areas.filter(function (a) { return a.active !== false; }).length + ' de ' + areas.length + ' activas' : 'Sin áreas' },
        { pane: 'chats', name: 'Conversaciones', info: 'Los chats de WhatsApp' },
        { pane: 'ai', name: 'Consumo de IA', info: usage.groqEnabled ? usage.requests + ' respuestas hoy' : 'Responde sin IA' },
        script
      ], ['El cliente toca el botón de tu página o escribe a tu WhatsApp.', 'El agente responde con el skill de tu negocio o con el del área desde donde escribió.', 'El chat queda en Conversaciones.']),
      agent('contable', 'accounting', 'Contable', 'Recibe documentos por WhatsApp, los guarda en Dropbox y los registra en el Blockchain contable', ['whatsapp', 'dropbox'], [
        { open: 'dropbox', name: 'Conexión Dropbox', info: resourceState('dropbox') === 'shared' ? 'La de P2L' : dropboxOn ? 'Conectado' : 'Sin conectar' },
        ledgerOn(c) ? { pane: 'ledger', name: 'Blockchain contable', info: 'CxC, CxP, ingresos y egresos' } : null,
        script
      ].filter(Boolean), ['Desde un celular autorizado envía el archivo a tu WhatsApp, con un comentario como «CxP 164.600 Renovación dominio».', 'Si falta el movimiento o el valor, el agente lo pregunta.', 'Luego queda en el Blockchain contable.']),
      agent('coach', 'coach', 'Language Coach', 'Da el curso de inglés A1 a C2 por WhatsApp, manos libres con notas de voz', ['whatsapp', 'groq'], [script],
        ['El estudiante escribe «Quiero practicar inglés».', 'Contesta con notas de voz, sin escribir.', 'Con «temario», «progreso» o «nivel B1» se mueve por el curso, y con «salir» termina.']),
      agent('bdadmin', 'bdadmin', 'BDadmin', 'Responde por WhatsApp preguntas sobre la base de datos de tu empresa', ['whatsapp', 'atlas', 'groq'],
        [{ open: 'atlas', name: 'Conexión Mongo', info: c.hasDataMongo ? 'Base propia' : 'Sin base propia' }, script],
        ['Desde un celular autorizado escribe «BDadmin».', 'Pregunta con tus palabras, por ejemplo «¿cuántos pedidos hubo hoy?». Solo consulta: no cambia datos.', 'Escribe «salir» para terminar.']),
      agent('movilidad', 'mobilityAgent', 'Agente de movilidad', 'Dice qué estación del Metro de Bogotá queda cerca de cualquier lugar y cómo llegar', ['whatsapp', 'geoapify', 'groq'],
        [{ open: 'geoapify', name: 'Conexión Mapas', info: resourceState('geoapify') === 'shared' ? 'La de P2L' : geoOn ? 'Conectada' : 'Sin conectar' }, script],
        ['La persona toca el botón de tu página o escribe «Agente de movilidad».', 'Pregunta por un lugar o comparte su ubicación.', 'Escribe «salir» para terminar.'])
    ];

    var landing = landingUrlOf(c);
    var pages = [
      simple('landing', 'Landing', 'La página pública de tu empresa', Boolean(landing), { href: landing, info: landing ? landingShort(landing) : '' }),
      simple('plans', 'Planes de tu landing', 'Los planes y precios que ven tus clientes', true, { info: ((c.landingPlans || []).length || 'Sin') + (c.landingPlans && c.landingPlans.length === 1 ? ' plan' : ' planes') }),
      simple('analytics', 'Usuarios en tiempo real', 'Visitas y presencia en tus páginas', true, { pane: 'live', info: planOn('liveAssist') ? 'Incluye asistencia en línea' : '' }),
      simple('devopsChat', 'Soporte P2L', 'Chat con el equipo de P2L', devopsChatEnabled(), { support: true })
    ];
    var extras = [
      simple('mobility', 'Movilidad', 'Solicitud de viajes por WhatsApp', comp.mobility && comp.mobility.enabled),
      simple('cad', 'Alertas CAD', 'Panel de alertas en el mapa', comp.cad && comp.cad.enabled)
    ].concat(contractedAssets(c).map(function (a) {
      return { kind: ASSET_PREFIX + a.id, name: a.label, about: a.hint, state: 'on' };
    }), MCP_ASSET_CATALOG.filter(function (a) { return !assetRowOf(c, a.id) && assetSelfManaged(a.id); }).map(function (a) {
      return { kind: ASSET_PREFIX + a.id, name: a.label, about: a.hint, state: 'off', info: 'Incluido en tu plan: enciéndelo aquí' };
    }));
    return [
      { id: 'connections', title: 'Conexiones', hint: 'Las cuentas de las que depende todo lo demás', cards: connections },
      { id: 'agents', title: 'Agentes de WhatsApp', tag: 'p2l-wa.js', hint: 'Cada agente atiende por WhatsApp y se abre desde tu página con su script', cards: agents },
      { id: 'pages', title: 'Panel y página web', hint: 'Lo que ven tus clientes y cómo te visitan', cards: pages },
      { id: 'extras', title: 'Paneles adicionales', hint: 'Movilidad y paneles que se encienden aparte', cards: extras, folded: true }
    ];
  }

  function pillHtml(s) {
    return '<span class="tg-pill is-' + s + '">' + STATE_LABEL[s] + '</span>';
  }
  /* Atributo que dice a dónde lleva una card o un renglón; '' si no lleva a ninguna parte. */
  function targetAttr(x, kind) {
    if (x.pane) return ' data-pane="' + x.pane + '"';
    if (x.support) return ' data-support';
    var open = x.open == null ? kind : x.open;
    return open ? ' data-open="' + esc(open) + '"' : '';
  }

  function cardHtml(card) {
    var head = '<span class="tg-card__top">' + (LOGO[card.kind] ? '<span class="tg-logo">' + LOGO[card.kind] + '</span>' : '') +
      '<strong>' + esc(card.name) + '</strong>' + pillHtml(card.state) + '</span>' +
      ((card.notices || []).length ? '<span class="tg-card__notices">' + card.notices.map(function (n) { return '<span class="tg-notice">' + esc(n) + '</span>'; }).join('') + '</span>' : '') +
      '<span class="tg-card__about">' + esc(card.about || '') + '</span>' +
      (card.info ? '<span class="tg-card__info">' + esc(card.info) + '</span>' : '');
    if (card.agent) {
      return '<article class="tg-card tg-card--agent is-' + card.state + '">' + head +
        '<span class="tg-card__needs">Conexiones que usa ' + card.needs.map(function (n) { return '<span class="tg-logo tg-logo--sm" title="' + esc(n) + '">' + LOGO[n] + '</span>'; }).join('') + '</span>' +
        (card.parts.length ? '<ul class="tg-parts">' + card.parts.map(function (p) {
          return '<li><button type="button"' + targetAttr(p, '') + '><strong>' + esc(p.name) + '</strong><span>' + esc(p.info) + '</span><i aria-hidden="true">›</i></button></li>';
        }).join('') + '</ul>' : '') +
        (card.how.length ? '<details class="tg-how"><summary>Cómo se usa por WhatsApp</summary><ol>' + card.how.map(function (h) { return '<li>' + esc(h) + '</li>'; }).join('') + '</ol></details>' : '') +
        '</article>';
    }
    if (card.state === 'none') return '<div class="tg-card is-none">' + head + '</div>';
    if (card.href) return '<a class="tg-card is-' + card.state + '" href="' + esc(card.href) + '" target="_blank" rel="noopener">' + head + '</a>';
    var target = card.kind === 'landing' ? '' : targetAttr(card, card.kind);
    return target ? '<button type="button" class="tg-card is-' + card.state + '"' + target + '>' + head + '</button>' : '<div class="tg-card is-' + card.state + '">' + head + '</div>';
  }

  function servicesHtml(c, conn) {
    var groups = serviceGroups(c, conn);
    var count = { all: 0, on: 0, todo: 0, off: 0, none: 0 };
    groups.forEach(function (g) { g.cards.forEach(function (card) { count.all += 1; count[card.state] += 1; }); });
    var filter = state.filter || 'all';
    if (filter !== 'all' && !count[filter]) filter = 'all';
    var chip = function (id, label) {
      return '<button type="button" class="tg-filter is-' + id + (filter === id ? ' is-selected' : '') + '" data-filter="' + id + '" aria-pressed="' + (filter === id) + '">' + label + ' <b>' + count[id] + '</b></button>';
    };
    return '<div id="tg-services"><div class="tg-filters">' + chip('all', 'Todos') + STATES.map(function (s) { return chip(s[0], s[1]); }).join('') + '</div>' +
      groups.map(function (g) {
        var cards = g.cards.filter(function (card) { return filter === 'all' || card.state === filter; });
        if (!cards.length) return '';
        var head = '<h3>' + g.title + (g.tag ? ' <code>' + g.tag + '</code>' : '') + '</h3><p>' + g.hint + '</p>';
        var grid = '<div class="tg-cards' + (g.id === 'agents' ? ' tg-cards--agents' : '') + '">' + cards.map(cardHtml).join('') + '</div>';
        return g.folded && filter === 'all'
          ? '<details class="tg-group"><summary><span>' + head + '</span><span class="tg-group__more">Ver ' + cards.length + '</span></summary>' + grid + '</details>'
          : '<section class="tg-group">' + head + grid + '</section>';
      }).join('') + '</div>';
  }

  /* ── WhatsApp de la empresa: los datos agrupados según de dónde salen, como en el Nitro Cluster ── */
  var META_ROUTE = 'Tu app › Casos de uso › Conecta con los clientes a través de WhatsApp › Personalizar › Configuración básica › Paso 2. Configuración de producción › Registrar tu número de teléfono de WhatsApp';

  function waField(id, label, hint, value, opts) {
    opts = opts || {};
    return '<label class="tg-field">' + label + (opts.optional ? ' <small>opcional</small>' : '') + '<span class="tg-field__hint">' + hint + '</span>' +
      '<input id="tg-wa-' + id + '"' + (opts.secret ? ' type="password" autocomplete="new-password"' : ' autocomplete="off"') + (opts.digits ? ' inputmode="numeric"' : '') +
      ' value="' + esc(value) + '" placeholder="' + esc(opts.placeholder || '') + '" /></label>';
  }
  function waGroup(tone, title, sub, url, urlText, body) {
    return '<fieldset class="tg-wag is-' + tone + '"><legend class="tg-sr">' + title + '</legend><div class="tg-wag__head"><strong aria-hidden="true">' + title + '</strong><span>' + sub + '</span>' +
      '<a href="' + url + '" target="_blank" rel="noopener">' + urlText + ' ↗</a></div><div class="tg-wag__grid">' + body + '</div></fieldset>';
  }

  function waFormHtml(conn) {
    var own = resourceState('whatsapp') === 'own';
    var v = function (k) { return own ? conn[k] || '' : ''; };
    var saved = '•••••••• guardado';
    var dots = function (label) {
      return '<label class="tg-field">' + label + '<span class="tg-field__hint">Depende de refactorii. No se puede ver ni cambiar.</span>' +
        '<input value="••••••••••••••••••••" disabled aria-label="' + label + ', oculto: depende de refactorii" /></label>';
    };
    var linked = own && conn.webhookSubscribed;
    return '<form id="tg-wa-form" class="tg-waform" autocomplete="off">' +
      waGroup('meta', 'App de Meta', 'Nombre, ID y clave secreta de la app', 'https://developers.facebook.com/apps', 'developers.facebook.com/apps',
        waField('metaAppName', 'App de Meta (nombre)', 'El nombre con el que la creaste', v('metaAppName'), { optional: true }) +
        waField('metaAppId', 'Meta App ID', '«Identificador de la aplicación»', v('metaAppId'), { digits: true }) +
        waField('appSecret', 'App Secret', 'Tu app › Configuración de la app › Información básica › «Clave secreta de la aplicación»', '', { secret: true, placeholder: own && conn.hasAppSecret ? saved : '' })) +
      waGroup('portfolio', 'Portafolio comercial', 'Usuario del sistema, su token y la cuenta de WhatsApp', 'https://business.facebook.com/settings/system-users', 'business.facebook.com',
        waField('systemUserId', 'Usuario del sistema (ID)', 'Usuarios › Usuarios del sistema › «Identificador»', v('systemUserId'), { digits: true, optional: true }) +
        waField('systemUserName', 'Usuario del sistema (nombre)', 'En el mismo lugar', v('systemUserName'), { optional: true }) +
        waField('accessToken', 'Access Token', 'Usuarios del sistema › Generar identificador, con caducidad «Nunca» y los permisos whatsapp_business_management y whatsapp_business_messaging', '', { secret: true, placeholder: own && conn.hasAccessToken ? saved : '' }) +
        waField('wabaName', 'WABA (nombre)', 'Configuración › Cuentas de WhatsApp', v('wabaName'), { optional: true })) +
      waGroup('waba', 'WhatsApp en la app de Meta', META_ROUTE, 'https://developers.facebook.com/apps', 'developers.facebook.com/apps',
        waField('wabaId', 'WABA ID', '«Identificador de la cuenta de mensajes»', v('wabaId'), { digits: true }) +
        waField('phoneNumberId', 'Phone Number ID', '«Identificador del número de teléfono»', v('phoneNumberId'), { digits: true }) +
        waField('displayPhone', 'Número visible', 'Con el código del país, por ejemplo +57 300 111 2233', v('displayPhone'))) +
      '<fieldset class="tg-wag is-cluster"><legend class="tg-sr">refactorii</legend><div class="tg-wag__head"><strong aria-hidden="true">refactorii</strong><span>Lo registramos en tu cuenta de Meta al guardar: no tienes que copiar nada</span>' +
      '<span class="tg-pill is-' + (linked ? 'on' : 'off') + '">' + (linked ? 'Conectado con Meta' : own ? 'Sin conectar con Meta' : 'Se conecta al guardar') + '</span></div>' +
      '<div class="tg-wag__grid">' + dots('Webhook') + dots('Verify token') + '</div></fieldset>' +
      '<div class="tg-waform__foot">' + (own ? '<button type="button" class="tg-btn ghost" id="tg-wa-connect">Volver a conectar con Meta</button>' : '') +
      '<button type="submit" class="tg-btn">Guardar y conectar</button></div></form>';
  }

  function whatsappSectionHtml(c, conn) {
    var s = resourceState('whatsapp');
    var p = servicePlan();
    if (!planOn('whatsapp')) return '<section class="tg-panel"><p class="tg-muted">Tu plan no incluye WhatsApp.</p></section>';
    var share = (c.agentWidgets || []).length && s !== 'expired' && s !== 'missing'
      ? '<section class="tg-panel tg-row"><div><h3>Comparte tu agente</h3><p class="tg-muted">El script para tu página y el enlace directo para un QR, redes o correo.</p></div><button type="button" class="tg-btn ghost" data-open="widgets">Ver scripts y enlaces</button></section>'
      : '';
    var note;
    if (s !== 'own') note = null;
    else if (!conn.webhookSubscribed) note = ['todo', 'Tus datos están guardados, falta conectar con Meta', 'Pulsa «Volver a conectar con Meta». Si no funciona, revisa los datos.'];
    else note = ['on', 'Atiendes con el WhatsApp de tu empresa', (conn.displayPhone ? conn.displayPhone + '. ' : '') + 'Último mensaje recibido: ' + (conn.lastWebhookAt ? formatWhen(conn.lastWebhookAt) : 'aún ninguno')];
    var form = waFormHtml(conn);
    if (s === 'shared' && !p.until) form = '<details class="tg-group"><summary><span><h3>Poner el WhatsApp de mi empresa</h3></span><span class="tg-group__more">Abrir</span></summary>' + form + '</details>';
    if (!note) return connectionCallout('whatsapp') + share + form;
    return '<div class="tg-callout is-' + note[0] + '"><strong>' + esc(note[1]) + '</strong><p>' + esc(note[2]) + '</p>' +
      (s === 'own' && conn.lastOutboundError ? '<p>Último error al enviar: ' + esc(conn.lastOutboundError) + '</p>' : '') + '</div>' + share + form;
  }

  function submitWa(ev) {
    ev.preventDefault();
    var body = {};
    ['metaAppName', 'metaAppId', 'appSecret', 'systemUserId', 'systemUserName', 'accessToken', 'wabaName', 'wabaId', 'phoneNumberId', 'displayPhone'].forEach(function (k) { body[k] = fieldVal('tg-wa-' + k); });
    if (!body.appSecret) delete body.appSecret;
    if (!body.accessToken) delete body.accessToken;
    sendWa(ev.target.querySelector('[type="submit"]'), '/public/portal/connection', 'PUT', body);
  }
  function sendWa(btn, path, method, body) {
    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Comprobando en Meta…';
    api(path, { method: method, body: body || {} }).then(function (out) {
      afterSave(out);
      if (out.webhook && !out.webhook.ok) {
        hideFlash('note');
        flash('err', 'Tus datos quedaron guardados, pero falta conectar con Meta: ' + out.webhook.message);
      } else flash('note', (out.webhook && out.webhook.message) || 'Guardado');
      window.scrollTo(0, 0);
    }).catch(function (e) {
      btn.disabled = false;
      btn.textContent = label;
      onError(e);
      window.scrollTo(0, 0);
    });
  }

  /* ── Menú lateral: una sección a la vez ── */
  var ICON = {
    home: '<path d="M4 20V9l8-5 8 5v11M9 20v-6h6v6"/>',
    whatsapp: '<path d="M4 20l1.3-4A8 8 0 1 1 8 18.8z"/><path d="M9 9.5c0 3 2.5 5.500 5.500 5.500"/>',
    chats: '<path d="M4 5h16v11H9l-5 4z"/>',
    areas: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
    brand: '<path d="M4 12l8-8h8v8l-8 8z"/><circle cx="16" cy="8" r="1.300"/>',
    ai: '<path d="M4 19V5M4 19h16M8 15v-4M12 15V8M16 15v-6"/>',
    geo: '<path d="M12 21s7-6.500 7-11.500a7 7 0 1 0-14 0C5 14.500 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.200"/>',
    ledger: '<path d="M5 4h14v16H5zM9 8h6M9 12h6M9 16h3"/>',
    live: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    out: '<path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9"/>'
  };
  function iconHtml(id) {
    return '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[id] + '</svg>';
  }

  function panesOf(c) {
    var wa = resourceState('whatsapp');
    var list = [
      { id: 'home', name: 'Mi servicio', sub: 'Todo lo de tu empresa y en qué momento de tu plan estás' },
      { id: 'whatsapp', name: 'WhatsApp', sub: 'La cuenta por donde atiende tu agente', alert: wa === 'expired' || wa === 'missing' },
      { id: 'chats', name: 'Conversaciones', sub: 'Los chats de tus clientes con el agente, en vivo' },
      { id: 'areas', name: 'Áreas y skills', sub: 'Qué sabe tu agente en cada una de tus páginas' },
      { id: 'brand', name: 'Marca del bot', sub: 'Cómo se presenta tu agente' },
      { id: 'ai', name: 'Consumo de IA', sub: 'Respuestas que ha dado tu agente' }
    ];
    if (planOn('geoapify')) list.push({ id: 'geo', name: 'Consumo de mapas', sub: 'Consultas de direcciones y rutas' });
    if (ledgerOn(c)) list.push({ id: 'ledger', name: 'Blockchain contable', sub: 'Cuentas por cobrar y por pagar, ingresos y egresos' });
    list.push({ id: 'live', name: 'Usuarios en tiempo real', sub: 'Quién está en tus páginas ahora' });
    return list;
  }

  function sideHtml(c, panes) {
    var p = servicePlan();
    return '<aside class="tg-side" id="tg-side"><div class="tg-side__brand"><span class="tg-logo tg-logo--lg">' + LOGO.p2l + '</span><div><strong>' + esc(c.name || 'Tu empresa') + '</strong><small>Panel de empresa</small></div></div>' +
      '<button type="button" class="tg-side__scope is-' + p.stage + '" data-pane="home"><strong>Plan ' + esc((c.planSpec && c.planSpec.name) || '') + '</strong><span>' + esc(stageShort()) + '</span></button>' +
      '<nav aria-label="Secciones del panel">' + panes.map(function (x) {
        return '<button type="button" class="tg-nav" data-pane="' + x.id + '">' + iconHtml(x.id) + '<span>' + x.name + '</span>' + (x.alert ? '<i class="tg-nav__alert" title="Por configurar"></i>' : '') + '</button>';
      }).join('') + '</nav>' +
      '<div class="tg-side__foot"><button type="button" class="tg-btn ghost" id="tg-logout">' + iconHtml('out') + ' Salir</button></div></aside>' +
      '<div class="tg-side__veil" data-menu></div>';
  }

  function wrapPane(id, html) {
    return '<div class="tg-pane" data-pane-id="' + id + '">' + html + '</div>';
  }

  function toggleMenu(open) {
    var app = document.querySelector('.tg-app');
    if (app) app.classList.toggle('is-menu', open);
    var btn = document.getElementById('tg-menu');
    if (btn) btn.setAttribute('aria-expanded', String(!!open));
  }

  function showPane(id) {
    var panes = panesOf(state.company || {});
    var pane = panes.filter(function (x) { return x.id === id; })[0] || panes[0];
    state.panelPane = pane.id;
    document.querySelectorAll('.tg-pane').forEach(function (n) { n.classList.toggle('is-on', n.getAttribute('data-pane-id') === pane.id); });
    document.querySelectorAll('.tg-nav').forEach(function (n) {
      var on = n.getAttribute('data-pane') === pane.id;
      n.classList.toggle('is-active', on);
      if (on) n.setAttribute('aria-current', 'page');
      else n.removeAttribute('aria-current');
    });
    $('#tg-title').textContent = pane.name;
    $('#tg-sub').textContent = pane.sub;
    toggleMenu(false);
    if (pane.id === 'ledger') loadLedger();
    if (pane.id === 'chats') scrollChatToEnd();
  }

  document.addEventListener('click', function (ev) {
    var btn = ev.target.closest && ev.target.closest('[data-open],[data-pane],[data-filter],[data-support],[data-menu],#tg-wa-connect');
    if (!btn || !state.company) return;
    if (btn.id === 'tg-wa-connect') return sendWa(btn, '/public/portal/connection/webhook', 'POST');
    if (btn.hasAttribute('data-menu')) return toggleMenu(!document.querySelector('.tg-app').classList.contains('is-menu'));
    if (btn.hasAttribute('data-filter')) {
      state.filter = btn.getAttribute('data-filter');
      document.getElementById('tg-services').outerHTML = servicesHtml(state.company, state.connection || {});
      return;
    }
    if (btn.hasAttribute('data-support')) {
      p2lSupportOpen = true;
      return renderP2lSupport();
    }
    if (btn.hasAttribute('data-open')) return openToolModal(btn.getAttribute('data-open'));
    closeToolModal();
    hideFlash('err');
    showPane(btn.getAttribute('data-pane'));
    window.scrollTo(0, 0);
  });

  function brandSectionHtml(b) {
    return '<section class="tg-panel tg-board__brand">' +
      '<div class="tg-grid tg-grid--brand">' +
      '<label class="tg-field"><span>Nombre</span><input id="tg-b-name" value="' + esc(b.botName) + '" placeholder="Nombre del bot" /></label>' +
      '<label class="tg-field"><span>Tono</span><input id="tg-b-tone" value="' + esc(b.tone) + '" placeholder="Tono" /></label>' +
      '<label class="tg-field"><span>Idioma</span><input id="tg-b-lang" value="' + esc(b.language) + '" placeholder="es" /></label>' +
      '<label class="tg-field"><span>Horario</span><input id="tg-b-hours" value="' + esc(b.hours) + '" placeholder="Lun-Vie…" /></label>' +
      '<label class="tg-field tg-field--wide"><span>Aviso legal</span><input id="tg-b-disc" value="' + esc(b.disclaimer) + '" placeholder="Asistente automatizado de…" /></label>' +
      '</div><button type="button" class="tg-btn" id="tg-save-brand">Guardar marca</button></section>';
  }

  function renderPanel() {
    var c = state.company;
    var conn = state.connection || {};
    var panes = panesOf(c);
    document.title = (c.name || 'Empresa') + ' · Bot WhatsApp IA';
    var root = $('#tg-root');
    root.className = 'tg-co';
    var html = {
      home: stageCardHtml() + servicesHtml(c, conn),
      whatsapp: whatsappSectionHtml(c, conn),
      chats: chatsSectionHtml(),
      areas: areasSectionHtml(c),
      brand: brandSectionHtml(c.brand || {}),
      ai: aiUsageHtml(c.aiUsage),
      geo: geoUsageHtml(c),
      ledger: ledgerSectionHtml(c),
      live: analyticsSectionHtml()
    };
    root.innerHTML =
      '<div class="tg-app">' + sideHtml(c, panes) + '<main class="tg-main">' +
      '<header class="tg-top"><button type="button" class="tg-btn ghost tg-menu" id="tg-menu" data-menu aria-label="Menú" aria-expanded="false" aria-controls="tg-side">☰</button>' +
      '<div class="tg-top__title"><h2 id="tg-title"></h2><p id="tg-sub"></p></div>' +
      (landingUrlOf(c)
        ? '<a class="tg-btn tg-landing-btn" href="' + esc(landingUrlOf(c)) + '" target="_blank" rel="noopener" title="Abre tu landing y prueba tu agente en vivo">Ver mi landing ↗</a>'
        : '') + '</header>' +
      '<p class="tg-err tg-hidden" id="tg-err" role="alert"></p>' +
      '<p class="tg-note tg-hidden" id="tg-note" role="status"></p>' +
      (c.serviceSuspended ? '<div class="tg-callout is-err"><strong>La mensualidad está vencida</strong><p>El servicio está en pausa y vuelve al pagar el mes.</p></div>' : '') +
      reminderHtml() +
      panes.map(function (x) { return wrapPane(x.id, html[x.id]); }).join('') +
      '</main></div>';

    $('#tg-logout').addEventListener('click', function () {
      stopChatLive();
      saveToken('');
      state.token = '';
      state.conversations = [];
      state.selectedWaFrom = '';
      state.ledger = null;
      state.panelPane = 'home';
      renderGate('');
    });
    $('#tg-save-brand').addEventListener('click', saveBrand);
    var openAreas = document.getElementById('tg-open-areas');
    if (openAreas) openAreas.addEventListener('click', function () { openToolModal('areas'); });
    var waForm = document.getElementById('tg-wa-form');
    if (waForm) waForm.addEventListener('submit', submitWa);
    bindLedger();
    startChatLive();
    applyPlanLocks();
    mountP2lSupportChat();
    showPane(state.panelPane);
  }

  function hideFlash(kind) {
    var n = $('#tg-' + kind);
    if (n) n.classList.add('tg-hidden');
  }

  /* Con una ventana abierta el mensaje sale en ella: detrás no se ve. */
  function flash(kind, msg) {
    var n = document.getElementById('tg-m-msg') || $('#tg-' + kind);
    if (!n) return;
    if (n.id === 'tg-m-msg') n.className = 'tg-' + kind;
    n.textContent = msg;
    n.classList.remove('tg-hidden');
    if (n.scrollIntoView) n.scrollIntoView({ block: 'nearest' });
    if (kind === 'note') setTimeout(function () { n.classList.add('tg-hidden'); }, 6000);
  }

  function afterSave(out) {
    if (out.company) state.company = out.company;
    if (out.connection) state.connection = out.connection;
    var keepFrom = state.selectedWaFrom;
    var keepRows = state.conversations.slice();
    renderPanel();
    state.selectedWaFrom = keepFrom;
    state.conversations = keepRows;
    renderChatPane();
    flash('note', 'Guardado');
  }

  function onError(e) {
    if (e.status === 401) {
      stopChatLive();
      closeToolModal();
      saveToken('');
      state.token = '';
      return renderGate('Tu sesión caducó. Vuelve a entrar con tu clave.');
    }
    flash('err', e.message || 'No se pudo guardar');
  }

  function saveBrand() {
    api('/public/portal/company', {
      method: 'PATCH',
      body: {
        brand: {
          botName: $('#tg-b-name').value.trim(),
          tone: $('#tg-b-tone').value.trim(),
          language: $('#tg-b-lang').value.trim(),
          hours: $('#tg-b-hours').value.trim(),
          disclaimer: $('#tg-b-disc').value.trim()
        }
      }
    }).then(afterSave).catch(onError);
  }

  /* ── chat de soporte P2L (mismo canal chatMessage del Semantic IDE) ── */

  var P2L_SUPPORT_TO = 'jaalza@gmail.com';
  var p2lSupportRows = [];
  var p2lSupportOpen = false;
  var p2lSupportUnread = 0;

  function p2lSupportMe() {
    return 'tg-portal-' + (state.companyId || '');
  }

  function p2lSupportRoom() {
    return 'direct-' + [p2lSupportMe(), P2L_SUPPORT_TO].sort().join('_');
  }

  function devopsChatEnabled() {
    if (isEnterprise()) return true;
    var caps = state.company && state.company.planSpec && state.company.planSpec.agentCapabilities;
    return !!(caps && caps.devopsChat === true);
  }

  function p2lSupportStoreKey() {
    return 'p2l-support-chat-' + (state.companyId || 'x');
  }

  function loadP2lSupportRows() {
    try {
      var raw = sessionStorage.getItem(p2lSupportStoreKey());
      var parsed = raw ? JSON.parse(raw) : [];
      p2lSupportRows = Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      p2lSupportRows = [];
    }
  }

  function saveP2lSupportRows() {
    try {
      var slim = p2lSupportRows.slice(-80).map(function (r) {
        return { id: r.id, text: r.text, mine: !!r.mine };
      });
      sessionStorage.setItem(p2lSupportStoreKey(), JSON.stringify(slim));
    } catch (e) {}
  }

  function flushP2lSupport() {
    if (!chatSocket || !chatSocket.connected) return;
    p2lSupportRows.forEach(function (row) {
      if (!row.pending || !row.payload) return;
      chatSocket.emit('chatMessage', row.payload);
      row.pending = false;
      row.payload = null;
    });
  }

  function mountP2lSupportChat(force) {
    var oldFab = document.getElementById('p2l-support-fab');
    var oldBox = document.getElementById('p2l-support-box');
    if (force === false) {
      if (oldFab) oldFab.remove();
      if (oldBox) oldBox.remove();
      p2lSupportOpen = false;
      return;
    }
    var on = devopsChatEnabled();
    if (!on && oldBox) oldBox.remove();
    if (!on) p2lSupportOpen = false;
    if (oldFab) oldFab.remove();
    if (on && !p2lSupportRows.length) loadP2lSupportRows();
    var fab = document.createElement('button');
    fab.id = 'p2l-support-fab';
    fab.type = 'button';
    fab.setAttribute('aria-label', 'Chat de soporte P2L');
    fab.innerHTML = '<span class="p2l-support-fab__mark">P2L</span><span>Soporte</span>';
    if (!on) {
      fab.className = 'is-locked';
      fab.setAttribute('aria-disabled', 'true');
      fab.title = 'Contrata Soporte Devops panel empresa (desde Growth) para activar este chat';
    } else {
      fab.title = 'Chat de soporte P2L';
      fab.addEventListener('click', function () {
        p2lSupportOpen = !p2lSupportOpen;
        p2lSupportUnread = 0;
        renderP2lSupport();
      });
    }
    document.body.appendChild(fab);
    if (on) renderP2lSupport();
  }

  function renderP2lSupport() {
    var fab = document.getElementById('p2l-support-fab');
    if (fab) fab.classList.toggle('has-unread', p2lSupportUnread > 0 && !p2lSupportOpen);
    var box = document.getElementById('p2l-support-box');
    if (!p2lSupportOpen) {
      if (box) box.remove();
      return;
    }
    if (!box) {
      box = document.createElement('section');
      box.id = 'p2l-support-box';
      box.className = 'p2l-support';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', 'Chat de soporte P2L');
      document.body.appendChild(box);
    }
    var company = (state.company && state.company.name) || 'tu empresa';
    var rows = p2lSupportRows.map(function (m) {
      return '<div class="p2l-support__row ' + (m.mine ? 'is-mine' : 'is-theirs') + '"><p>' + esc(m.text) + '</p></div>';
    }).join('');
    box.innerHTML =
      '<header class="p2l-support__head"><div><strong>Soporte P2L</strong><span>Devops · ' + esc(company) + '</span></div>' +
      '<button type="button" id="p2l-support-close" aria-label="Cerrar">×</button></header>' +
      '<div class="p2l-support__log" id="p2l-support-log">' +
      (rows || '<p class="p2l-support__empty">Escribe a soporte P2L. La respuesta llega por el mismo chat del Semantic IDE.</p>') +
      '</div>' +
      '<form class="p2l-support__form" id="p2l-support-form">' +
      '<input id="p2l-support-input" maxlength="2000" placeholder="Mensaje para soporte P2L" autocomplete="off" />' +
      '<button type="submit">Enviar</button></form>';
    var log = document.getElementById('p2l-support-log');
    if (log) log.scrollTop = log.scrollHeight;
    document.getElementById('p2l-support-close').addEventListener('click', function () {
      p2lSupportOpen = false;
      renderP2lSupport();
    });
    document.getElementById('p2l-support-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var input = document.getElementById('p2l-support-input');
      var text = input && input.value ? input.value.trim() : '';
      if (!text) return;
      sendP2lSupport(text);
      input.value = '';
    });
    var input = document.getElementById('p2l-support-input');
    if (input) input.focus();
  }

  function sendP2lSupport(text) {
    var me = p2lSupportMe();
    var room = p2lSupportRoom();
    var company = (state.company && state.company.name) || 'Empresa';
    var message = {
      id: 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      text: text,
      from: me,
      to: P2L_SUPPORT_TO,
      fromName: company,
      fromProfile: 'techguard-wa-portal',
      chatId: room,
      roomId: room,
      timestamp: new Date().toISOString()
    };
    var payload = {
      message: message,
      from: me,
      to: P2L_SUPPORT_TO,
      text: text,
      chatId: room,
      roomId: room
    };
    var row = { id: message.id, text: text, mine: true, pending: true, payload: payload };
    p2lSupportRows.push(row);
    saveP2lSupportRows();
    renderP2lSupport();
    flushP2lSupport();
  }

  function onP2lSupportMessage(data) {
    if (!devopsChatEnabled()) return;
    var msg = (data && data.message) || data || {};
    var me = p2lSupportMe();
    var from = String(msg.from || (data && data.from) || '');
    var to = String(msg.to || (data && data.to) || '');
    if (!from || from === me) return;
    if (to && to !== me) return;
    var text = String(msg.text || '').trim();
    if (!text) return;
    if (msg.id && p2lSupportRows.some(function (row) { return row.id === msg.id; })) return;
    p2lSupportRows.push({ id: msg.id || ('in_' + Date.now()), text: text, mine: false });
    saveP2lSupportRows();
    if (!p2lSupportOpen) p2lSupportUnread += 1;
    if (document.getElementById('p2l-support-fab')) renderP2lSupport();
  }

  /* ── arranque ────────────────────────────────────────────────────────── */

  function boot() {
    mountP2lSupportChat(false);
    state.companyId = readCompanyId();
    if (!state.companyId) {
      $('#tg-root').className = 'tg-co';
      $('#tg-root').innerHTML =
        '<div class="tg-gate"><div class="tg-gate__card">' +
        '<p class="tg-gate__brand">P2L</p>' +
        '<p class="tg-gate__eyebrow">Panel de empresa</p>' +
        '<p class="tg-gate__lead">Este enlace no trae el identificador de tu empresa. ' +
        'Abre el enlace completo que te envió el cluster.</p></div></div>';
      return;
    }
    state.token = loadToken();
    var fromSignup = (location.hash || '').match(/(?:^#|&)k=([^&]+)/);
    if (fromSignup) {
      /* Recién registrada desde la landing: la clave viaja en el fragmento (no llega a ningún servidor). */
      try { history.replaceState(null, '', location.pathname + location.search); } catch (_) { location.hash = ''; }
      $('#tg-root').innerHTML = '<p class="tg-loading">Entrando a tu panel…</p>';
      return api('/public/portal/login', {
        method: 'POST',
        body: { companyId: state.companyId, companyKey: decodeURIComponent(fromSignup[1]) }
      })
        .then(function (out) {
          state.token = out.token;
          saveToken(out.token);
          state.company = out.company;
          state.connection = out.connection;
          renderPanel();
        })
        .catch(function (e) {
          if (window.console) console.warn('[panel] entrada desde el registro:', e && (e.stack || e.message || e));
          renderGate(state.token ? '' : 'No pudimos entrar con la clave del registro: escríbela aquí.');
        });
    }
    if (!state.token) return renderGate('');
    $('#tg-root').innerHTML = '<p class="tg-loading">Cargando tu panel…</p>';
    api('/public/portal/session')
      .then(function (out) {
        state.company = out.company;
        state.connection = out.connection;
        renderPanel();
      })
      .catch(function () {
        saveToken('');
        state.token = '';
        renderGate('');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
