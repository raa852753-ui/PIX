// Dashboard for the payment links stored in D1. It reads GET /api/links, which
// accepts ?q= (id or description) and ?status=pending|paid|expired|cancelled.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var STATUS = {
    pending: 'Pendente',
    paid: 'Pago',
    expired: 'Expirado',
    cancelled: 'Cancelado'
  };

  var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  var when = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

  var seq = 0;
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

  function render(links) {
    var rows = $('rows');
    rows.textContent = '';

    links.forEach(function (link) { rows.appendChild(row(link)); });

    var counts = { pending: 0, paid: 0, expired: 0, cancelled: 0 };
    links.forEach(function (link) {
      if (counts[link.status] !== undefined) counts[link.status]++;
    });

    var parts = [links.length === 1 ? '1 link' : links.length + ' links'];
    if (counts.pending) parts.push(counts.pending + ' pendente' + (counts.pending > 1 ? 's' : ''));
    if (counts.paid) parts.push(counts.paid + ' pago' + (counts.paid > 1 ? 's' : ''));
    if (counts.expired) parts.push(counts.expired + ' expirado' + (counts.expired > 1 ? 's' : ''));
    if (counts.cancelled) parts.push(counts.cancelled + ' cancelado' + (counts.cancelled > 1 ? 's' : ''));
    $('summary').textContent = parts.join(' · ');

    $('tablewrap').hidden = links.length === 0;
    $('empty').hidden = links.length !== 0;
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

  function load() {
    var mine = ++seq;
    var params = new URLSearchParams();
    var q = $('q').value.trim();
    var status = $('status').value;

    if (q) params.set('q', q);
    if (status) params.set('status', status);
    var query = params.toString();

    fetch('/api/links' + (query ? '?' + query : ''), {
      headers: { accept: 'application/json' },
      cache: 'no-store'
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (mine !== seq) return;
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          hideError();
          render(Array.isArray(data.links) ? data.links : []);
        });
      })
      .catch(function (err) {
        if (mine !== seq) return;
        $('summary').textContent = 'Falha ao carregar';
        $('tablewrap').hidden = true;
        $('empty').hidden = true;
        showError('Não foi possível carregar os links (' + (err.message || 'erro de rede') + ').');
      });
  }

  function loadSoon() {
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  }

  $('q').addEventListener('input', loadSoon);
  $('status').addEventListener('change', load);
  $('reload').addEventListener('click', load);

  load();
})();
