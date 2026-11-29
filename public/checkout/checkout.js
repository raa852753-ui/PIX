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

  function fail(message) {
    $('error').textContent = message;
    $('error').hidden = false;
    $('qr').hidden = true;
    $('copy').hidden = true;
  }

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
