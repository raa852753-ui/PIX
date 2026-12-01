// Dashboard for the payment links stored in D1. The list is behind a password:
// POST /api/dashboard/session swaps DASHBOARD_TOKEN for an HttpOnly cookie, and
// GET /api/links answers 401 without it. It also accepts ?q=, ?status=,
// ?limit= and ?offset=, and replies with one page plus the totals.
(function () {
  'use strict';

  var PAGE = 50;

  var $ = function (id) { return document.getElementById(id); };

  var STATUS = {
    pending: 'Pendente',
    paid: 'Pago',
    expired: 'Expirado',
    cancelled: 'Cancelado'
  };

  var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  var when = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

  var state = { items: [], total: 0, seq: 0, busy: false, everLoaded: false, psp: '' };
  var timer = 0;

  function formatWhen(ms) {
    if (!ms) return '—';
    try { return when.format(new Date(ms)); } catch (err) { return '—'; }
  }

  function cell(text, className) {
    var td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function row(link) {
    var tr = document.createElement('tr');

    tr.appendChild(cell(money.format(Number(link.amount) || 0), 'num'));

    var statusCell = document.createElement('td');
    var badge = document.createElement('span');
    var key = STATUS[link.status] ? link.status : 'expired';
    badge.className = 'badge ' + key;
    badge.textContent = STATUS[key] || link.status || '—';
    statusCell.appendChild(badge);

    // A key link has no PSP behind it, so nothing here can confirm it was paid.
    if (link.kind === 'key') {
      var tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'Chave Pix';
      tag.title = 'Pix code inside the link: sem PSP, o painel não confirma o pagamento.';
      statusCell.appendChild(tag);
    }

    tr.appendChild(statusCell);

    tr.appendChild(cell(formatWhen(link.createdAt), 'date'));
    tr.appendChild(cell(link.description || '—', 'desc'));

    var action = document.createElement('td');
    var open = document.createElement('a');
    open.className = 'open';
    open.href = link.url || '/checkout/' + encodeURIComponent(link.id);
    open.target = '_blank';
    open.rel = 'noopener';
    open.textContent = 'Abrir';
    action.appendChild(open);
    tr.appendChild(action);

    return tr;
  }

  function plural(count, one, many) {
    return count + ' ' + (count === 1 ? one : many);
  }

  function summaryText(counts) {
    counts = counts || {};
    var all = Number(counts.all) || 0;
    var parts = [plural(all, 'link', 'links')];
    if (counts.pending) parts.push(plural(counts.pending, 'pendente', 'pendentes'));
    if (counts.paid) parts.push(plural(counts.paid, 'pago', 'pagos'));
    if (counts.expired) parts.push(plural(counts.expired, 'expirado', 'expirados'));
    if (counts.cancelled) parts.push(plural(counts.cancelled, 'cancelado', 'cancelados'));
    return parts.join(' · ');
  }

  function updatePager() {
    var shown = state.items.length;
    var total = state.total;
    $('shown').textContent = total ? 'Mostrando ' + shown + ' de ' + total : '';
    $('more').hidden = shown >= total;
    $('more').disabled = state.busy;
    $('more').textContent = state.busy ? 'Carregando…' : 'Carregar mais';
    $('pager').hidden = total === 0;
  }

  function render(counts) {
    $('summary').textContent = summaryText(counts);
    $('tablewrap').hidden = state.total === 0;

    var empty = $('empty');
    empty.hidden = state.total !== 0;
    empty.textContent = 'Nenhum link encontrado. Gere um link na página inicial.';

    updatePager();
  }

  function showError(message) {
    var box = $('msg');
    box.textContent = message;
    box.hidden = false;
  }

  function hideError() {
    var box = $('msg');
    box.textContent = '';
    box.hidden = true;
  }

  function showLogin(message) {
    $('login').hidden = false;
    $('controls').hidden = true;
    $('tablewrap').hidden = true;
    $('empty').hidden = true;
    $('pager').hidden = true;
    $('logout').hidden = true;
    $('summary').textContent = 'Acesso restrito';

    var box = $('loginMsg');
    box.textContent = message || 'Digite a senha para ver os links.';
    box.hidden = false;

    if (document.activeElement !== $('pass')) $('pass').focus();
  }

  function hideLogin() {
    $('login').hidden = true;
    $('loginMsg').hidden = true;
    $('loginMsg').textContent = '';
    $('controls').hidden = false;
    $('logout').hidden = false;
  }

  // reset=true starts again from the newest link; reset=false appends the page
  // after the ones already on screen.
  function load(reset) {
    if (state.busy && !reset) return;

    var mine = ++state.seq;
    var params = new URLSearchParams();
    var q = $('q').value.trim();
    var status = $('status').value;

    if (q) params.set('q', q);
    if (status) params.set('status', status);
    params.set('limit', String(PAGE));
    params.set('offset', String(reset ? 0 : state.items.length));

    state.busy = true;
    updatePager();

    fetch('/api/links?' + params.toString(), {
      headers: { accept: 'application/json' },
      cache: 'no-store'
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (mine !== state.seq) return;

          if (res.status === 401) {
            state.busy = false;
            showLogin(state.everLoaded
              ? 'Sessão expirada. Digite a senha novamente.'
              : 'Digite a senha para ver os links.');
            return;
          }

          if (res.status === 503) {
            state.busy = false;
            showLogin('Este painel ainda não tem senha configurada (DASHBOARD_TOKEN).');
            return;
          }

          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);

          hideError();

          if (reset) {
            $('rows').textContent = '';
            state.items = [];
          }

          var rows = $('rows');
          (Array.isArray(data.links) ? data.links : []).forEach(function (link) {
            rows.appendChild(row(link));
            state.items.push(link);
          });

          state.total = Number(data.total) || 0;
          state.psp = data.psp || '';
          state.busy = false;
          state.everLoaded = true;
          render(data.counts || {});
        });
      })
      .catch(function (err) {
        if (mine !== state.seq) return;
        state.busy = false;
        $('summary').textContent = 'Falha ao carregar';
        $('tablewrap').hidden = true;
        $('empty').hidden = true;
        $('pager').hidden = true;
        showError('Não foi possível carregar os links (' + (err.message || 'erro de rede') + ').');
      });
  }

  function loadSoon() {
    clearTimeout(timer);
    timer = setTimeout(function () { load(true); }, 250);
  }

  function loginMessage(code) {
    if (code === 'unauthorized') return 'Senha incorreta.';
    if (code === 'dashboard_not_configured') return 'Painel sem senha configurada (DASHBOARD_TOKEN).';
    if (code === 'forbidden_origin') return 'Origem não permitida.';
    return 'Não foi possível entrar (' + code + ').';
  }

  $('loginForm').addEventListener('submit', function (event) {
    event.preventDefault();

    var token = $('pass').value;
    if (!token) return;

    $('enter').disabled = true;

    fetch('/api/dashboard/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: token })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          $('pass').value = '';
          hideLogin();
          load(true);
        });
      })
      .catch(function (err) {
        showLogin(loginMessage(err.message || 'erro de rede'));
      })
      .then(function () {
        $('enter').disabled = false;
      });
  });

  $('logout').addEventListener('click', function () {
    fetch('/api/dashboard/session', { method: 'DELETE' })
      .catch(function () {})
      .then(function () {
        state.items = [];
        state.total = 0;
        state.seq++;
        $('rows').textContent = '';
        showLogin('Você saiu do painel.');
      });
  });

  $('q').addEventListener('input', loadSoon);
  $('status').addEventListener('change', function () { load(true); });
  $('reload').addEventListener('click', function () { load(true); });
  $('more').addEventListener('click', function () { load(false); });

  load(true);
})();
