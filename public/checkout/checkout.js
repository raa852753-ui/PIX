// Checkout page: reads the payment details from the URL and renders the Pix QR.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(window.location.search);

  // Payment links look like /checkout/<token>: the token carries the charge
  // details, so the URL itself shows no name or city parameters.
  var segments = window.location.pathname.split('/').filter(Boolean);
  var token = segments[0] === 'checkout' && segments.length > 1 ? segments[1] : '';
  var tokenData = token ? PixCode.decodeToken(token) || {} : {};

  function param(name, fallback) {
    var value = params.get(name);
    if (value !== null && value.trim() !== '') return value.trim();
    var fromToken = tokenData[name];
    if (fromToken !== undefined && fromToken !== null && String(fromToken).trim() !== '') {
      return String(fromToken).trim();
    }
    return fallback;
  }

  var amountRaw = parseFloat(param('amount', '20.67'));
  var amount = isNaN(amountRaw) || amountRaw < 0 ? 0 : amountRaw;

  var opts = {
    key: param('key', 'jonnasfonini@gmail.com'),
    name: param('name', 'Loja Pix'),
    city: param('city', 'Sao Paulo'),
    description: param('description', 'Invoice #4'),
    txid: param('txid', 'ORDER123'),
    amount: amount
  };

  var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  var amountText = amount === 0 ? 'a combinar' : money.format(amount);

  $('amount').textContent = amountText;
  $('stepAmount').textContent = amountText;
  $('merchantName').textContent = opts.name;
  $('merchantCity').textContent = opts.city;
  $('receiver').textContent = opts.name;
  $('orderId').textContent = opts.txid || '—';
  $('description').textContent = opts.description || '—';
  $('avatar').textContent = (opts.name.charAt(0) || 'P').toUpperCase();
  document.title = 'Pix ' + amountText + ' · ' + opts.name;

  var problem = PixCode.validate(opts);
  if (problem) {
    $('error').textContent = problem;
    $('error').hidden = false;
    $('pay').hidden = true;
    return;
  }

  var payload = PixCode.build(opts);
  $('qr').innerHTML = PixCode.makeQR(payload, 8);
  $('code').textContent = payload;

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

  $('toggle').addEventListener('click', function () {
    var code = $('code');
    code.classList.toggle('collapsed');
    $('toggle').textContent = code.classList.contains('collapsed')
      ? 'Mostrar código completo'
      : 'Ocultar código';
  });

  // 15 minute countdown, like a real Pix charge.
  var left = 15 * 60;
  var timer = $('timer');
  var tick = function () {
    var minutes = Math.floor(left / 60);
    var seconds = left % 60;
    timer.textContent = minutes + ':' + (seconds < 10 ? '0' : '') + seconds;
    if (left <= 0) {
      clearInterval(handle);
      timer.textContent = 'expirado';
      return;
    }
    left -= 1;
  };
  tick();
  var handle = setInterval(tick, 1000);
})();
