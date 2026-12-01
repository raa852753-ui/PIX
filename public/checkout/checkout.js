// Payment page. Three kinds of links are supported:
//   /checkout/pl_<hex>  -> server-side Pix charge, state read from /api/links/:id
//   /checkout/?c=<b64>  -> Pix code made in another app, carried in the URL
//   /checkout/<token>   -> legacy static link carried entirely in the URL
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(window.location.search);
  var segments = window.location.pathname.split('/').filter(Boolean);
  var token = segments[0] === 'checkout' && segments.length > 1 ? segments[1] : '';

  var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  function hideCode() {
    $('qr').innerHTML = '';
    $('qr').hidden = true;
    $('copy').hidden = true;
    $('steps').hidden = true;
  }

  function bindCopy(getCode) {
    $('copy').addEventListener('click', function () {
      var code = getCode();
      if (!code) return;
      var button = $('copy');
      var done = function () {
        button.textContent = 'Código copiado!';
        setTimeout(function () { button.textContent = 'Copiar código Pix'; }, 1800);
      };
      var fallback = function () {
        var area = document.createElement('textarea');
        area.value = code;
        document.body.appendChild(area);
        area.select();
        try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
        document.body.removeChild(area);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(done, fallback);
      } else {
        fallback();
      }
    });
  }

  if (params.get('c')) {
    codeFlow(params.get('c'));
  } else if (/^pl_/.test(token)) {
    serverFlow(token);
  } else {
    staticFlow();
  }

  // ------------------------------------------------ server-side payment link

  function serverFlow(id) {
    var countdown = null;
    var poll = null;
    var qrCode = '';

    function stopTimers() {
      if (countdown) { clearInterval(countdown); countdown = null; }
      if (poll) { clearTimeout(poll); poll = null; }
    }

    function fail(message) {
      stopTimers();
      hideCode();
      $('expires').hidden = true;
      $('countdown').hidden = true;
      $('paid').hidden = true;
      $('error').textContent = message;
      $('error').hidden = false;
    }

    function showPaid(paidAt) {
      stopTimers();
      hideCode();
      $('expires').hidden = true;
      $('countdown').hidden = true;
      $('error').hidden = true;
      $('paid').hidden = false;
      if (paidAt) {
        var when = new Date(paidAt);
        $('paidWhen').textContent = 'Recebido em ' + when.toLocaleString('pt-BR');
        $('paidWhen').hidden = false;
      }
      document.title = 'Pix · Pago';
    }

    function showExpired() {
      stopTimers();
      hideCode();
      $('expires').hidden = true;
      $('countdown').hidden = true;
      $('paid').hidden = true;
      $('error').textContent = 'Este link expirou.';
      $('error').hidden = false;
      document.title = 'Pix · Expirado';
    }

    function clock(ms) {
      var total = Math.max(0, Math.floor(ms / 1000));
      var h = Math.floor(total / 3600);
      var m = Math.floor((total % 3600) / 60);
      var s = total % 60;
      var mm = String(m).padStart(2, '0');
      var ss = String(s).padStart(2, '0');
      return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
    }

    function startCountdown(expiresAt) {
      if (countdown) { clearInterval(countdown); countdown = null; }
      var label = $('expires');
      var tick = function () {
        var left = expiresAt - Date.now();
        if (left <= 0) { showExpired(); return; }
        label.textContent = 'Expira em ' + clock(left);
        label.hidden = false;
        $('countdown').hidden = false;
      };
      tick();
      if (expiresAt > Date.now()) countdown = setInterval(tick, 1000);
    }

    function schedulePoll() {
      if (poll) clearTimeout(poll);
      poll = setTimeout(load, 4000);
    }

    function render(data) {
      if (data.status === 'paid') { showPaid(data.paidAt); return; }
      if (data.status === 'expired') { showExpired(); return; }
      if (data.status !== 'pending') {
        fail('Este pagamento não está mais disponível.');
        return;
      }
      if (!data.qrCode) { fail('Código Pix indisponível.'); return; }

      qrCode = data.qrCode;
      $('qr').innerHTML = PixCode.makeQR(qrCode, 8);
      $('qr').hidden = false;
      $('copy').hidden = false;
      $('steps').hidden = false;
      $('paid').hidden = true;
      $('error').hidden = true;
      if (data.expiresAt) startCountdown(data.expiresAt);
    }

    function load() {
      poll = null;
      fetch('/api/links/' + encodeURIComponent(id), { headers: { accept: 'application/json' } })
        .then(function (response) {
          return response.json().then(function (data) { return { ok: response.ok, status: response.status, data: data }; });
        })
        .then(function (res) {
          if (!res.ok) {
            $('amount').hidden = true;
            document.title = res.status === 404 ? 'Link inválido' : 'Pagamento Pix';
            fail(res.status === 404 ? 'Link inválido ou incompleto.' : 'Não foi possível carregar este link.');
            return;
          }
          $('amount').textContent = money.format(res.data.amount);
          var order = $('orderNo');
          if (order) { order.textContent = res.data.id || id; order.hidden = false; }
          if (document.title.indexOf('Pago') === -1) document.title = 'Pix · ' + money.format(res.data.amount);
          render(res.data);
          if (res.data.status === 'pending') schedulePoll();
        })
        .catch(function () {
          fail('Não foi possível carregar este link.');
        });
    }

    bindCopy(function () { return qrCode; });
    load();
  }

  // ------------------------------------------------ Pix code from another app

  // There is no PSP behind this code, so the page only shows it: the payment
  // lands in the other app's account and nothing here can confirm it.
  function codeFlow(encoded) {
    var parsed = PixCode.decodeCode(encoded);
    if (!parsed) {
      document.title = 'Link inválido';
      $('amount').hidden = true;
      $('error').textContent = 'Link inválido ou incompleto.';
      $('error').hidden = false;
      hideCode();
      return;
    }

    var amountText = parsed.amount > 0 ? money.format(parsed.amount) : 'Valor livre';
    $('amount').textContent = amountText;
    document.title = 'Pix · ' + amountText;

    try {
      $('qr').innerHTML = PixCode.makeQR(parsed.code, 8);
    } catch (err) {
      $('error').textContent = 'Não foi possível exibir o código Pix.';
      $('error').hidden = false;
      hideCode();
      return;
    }

    $('qr').hidden = false;
    $('copy').hidden = false;
    $('steps').hidden = false;
    $('error').hidden = true;
    bindCopy(function () { return parsed.code; });
  }

  // ------------------------------------------------ legacy static link

  function staticFlow() {
    var tokenData = token ? PixCode.decodeToken(token) : null;
    var tokenBroken = Boolean(token) && !tokenData;
    tokenData = tokenData || {};

    // A broken or truncated link must never fall back to a default receiver.
    if (tokenBroken) {
      document.title = 'Link inválido';
      $('amount').hidden = true;
      $('error').textContent = 'Link inválido ou incompleto.';
      $('error').hidden = false;
      hideCode();
      return;
    }

    // The token in the path *is* the charge, so it stays authoritative: while
    // it is present the query string is never read. Otherwise whoever received
    // a link could append ?key=... and have the buyer pay someone else.
    function param(name, fallback) {
      var value = token ? tokenData[name] : params.get(name);
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        return String(value).trim();
      }
      return fallback;
    }

    var amountRaw = parseFloat(param('amount', '0'));
    var amount = isNaN(amountRaw) || amountRaw < 0 ? 0 : amountRaw;

    // Receiver data is only used to build the payload; it is never displayed.
    var opts = {
      key: param('key', ''),
      name: param('name', 'Loja Pix'),
      city: param('city', 'Sao Paulo'),
      description: param('description', ''),
      txid: param('txid', ''),
      amount: amount
    };

    // Without a Pix key no code can be built; never substitute a key of our
    // own for the missing one.
    if (!opts.key) {
      document.title = 'Link inválido';
      $('amount').hidden = true;
      $('error').textContent = 'Link inválido ou incompleto.';
      $('error').hidden = false;
      hideCode();
      return;
    }

    var amountText = amount === 0 ? 'Valor livre' : money.format(amount);
    $('amount').textContent = amountText;
    document.title = 'Pix · ' + amountText;

    function fail(message) {
      $('error').textContent = message;
      $('error').hidden = false;
      hideCode();
    }

    // Expiry is part of the link itself: once the timestamp passes, the QR Code
    // is never rendered, so the link simply stops working.
    var expiresAt = Number(param('expires', '0')) || 0;
    var timer = null;

    function stopCountdown() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function expire() {
      stopCountdown();
      $('expires').hidden = true;
      $('countdown').hidden = true;
      fail('Este link expirou.');
    }

    function clock(ms) {
      var total = Math.max(0, Math.floor(ms / 1000));
      var h = Math.floor(total / 3600);
      var m = Math.floor((total % 3600) / 60);
      var s = total % 60;
      var mm = String(m).padStart(2, '0');
      var ss = String(s).padStart(2, '0');
      return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
    }

    function startCountdown() {
      var label = $('expires');
      var tick = function () {
        var left = expiresAt - Date.now();
        if (left <= 0) { expire(); return; }
        label.textContent = 'Expira em ' + clock(left);
        label.hidden = false;
        $('countdown').hidden = false;
      };
      tick();
      if (expiresAt > Date.now()) timer = setInterval(tick, 1000);
    }

    if (expiresAt && Date.now() >= expiresAt) { expire(); return; }

    var problem = PixCode.validate(opts);
    if (problem) { fail(problem); return; }

    var payload;
    try {
      payload = PixCode.build(opts);
    } catch (err) {
      fail('Não foi possível gerar o código Pix.');
      return;
    }

    $('qr').innerHTML = PixCode.makeQR(payload, 8);
    $('qr').hidden = false;
    $('copy').hidden = false;
    $('steps').hidden = false;
    $('error').hidden = true;
    if (expiresAt) startCountdown();

    bindCopy(function () { return payload; });
  }
})();
