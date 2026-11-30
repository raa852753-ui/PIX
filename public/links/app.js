// Dashboard for the payment links stored in D1. It reads GET /api/links, which
// accepts ?q= (id or description), ?status=pending|paid|expired|cancelled,
// ?limit= and ?offset=, and answers with one page plus the totals.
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

  var state = { items: [], total: 0, seq: 0, busy: false };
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
    tr.appendChild(statusCell);

    tr.appendChild(cell(formatWhen(link.createdAt), 'date'));
    tr.appendChild(cell(link.description || '—', 'desc'));

    var action = document.createElement('td');
    var open = document.createElement('a');
    open.className = 'open';
    open.href = '/checkout/' + encodeURIComponent(link.id);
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
    $('empty').hidden = state.total !== 0;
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
          state.busy = false;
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

  $('q').addEventListener('input', loadSoon);
  $('status').addEventListener('change', function () { load(true); });
  $('reload').addEventListener('click', function () { load(true); });
  $('more').addEventListener('click', function () { load(false); });

  load(true);
})();
