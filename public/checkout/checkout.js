// Payment page: reads the charge from the URL and shows only the amount,
// the Pix QR Code and the copy button.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(window.location.search);

  // Payment links look like /checkout/<token>: the token carries the charge
  // details, so the URL itself shows no name or city parameters.
  var segments = window.location.pathname.split('/').filter(Boolean);
  var token = segments[0] === 'checkout' && segments.length > 1 ? segments[1] : '';
  var decoded = token ? PixCode.decodeToken(token) : null;
  var tokenBroken = Boolean(token) && !decoded;
  var tokenData = decoded || {};

  function param(name, fallback) {
    var value = params.get(name);
    if (value !== null && value.trim() !== '') return value.trim();
    var fromToken = tokenData[name];
    if (fromToken !== undefined && fromToken !== null && String(fromToken).trim() !== '') {
      return String(fromToken).trim();
    }
    return fallback;
  }

  var amountRaw = parseFloat(param('amount', '0'));
  var amount = isNaN(amountRaw) || amountRaw < 0 ? 0 : amountRaw;

  // Receiver data is only used to build the payload; it is never displayed.
  var opts = {
    key: param('key', 'jonnasfonini@gmail.com'),
    name: param('name', 'Loja Pix'),
    city: param('city', 'Sao Paulo'),
    description: param('description', ''),
    txid: param('txid', ''),
    amount: amount
  };

  var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  var amountText = amount === 0 ? 'Valor livre' : money.format(amount);

  $('amount').textContent = amountText;
  document.title = 'Pix · ' + amountText;

  // A broken or truncated link must never fall back to a default receiver.
  if (tokenBroken) {
    document.title = 'Link inválido';
    $('amount').hidden = true;
    fail('Link inválido ou incompleto.');
    return;
  }

  function fail(message) {
    $('error').textContent = message;
    $('error').hidden = false;
    $('qr').innerHTML = '';
    $('qr').hidden = true;
    $('copy').hidden = true;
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
  $('error').hidden = true;
  if (expiresAt) startCountdown();

  $('copy').addEventListener('click', function () {
    var button = $('copy');
    var done = function () {
      button.textContent = 'Código copiado!';
      setTimeout(function () { button.textContent = 'Copiar código Pix'; }, 1800);
    };
    var fallback = function () {
      var area = document.createElement('textarea');
      area.value = payload;
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
      document.body.removeChild(area);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(payload).then(done, fallback);
    } else {
      fallback();
    }
  });
})();
