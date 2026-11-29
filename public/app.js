// Generator page: wires the form to the shared PixCode helpers.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  function readForm() {
    var amount = parseFloat($('amount').value);
    return {
      key: $('key').value.trim(),
      name: $('name').value.trim(),
      city: $('city').value.trim(),
      description: $('description').value,
      txid: $('txid').value.trim(),
      amount: isNaN(amount) ? 0 : amount
    };
  }

  function renderRow(label, value) {
    var li = document.createElement('li');
    var b = document.createElement('b');
    b.textContent = value;
    li.appendChild(document.createTextNode(label));
    li.appendChild(b);
    return li;
  }

  function showError(message) {
    $('error').textContent = message;
    $('error').hidden = false;
    $('result').hidden = true;
    $('hint').hidden = true;
  }

  function render() {
    var opts = readForm();
    var problem = PixCode.validate(opts);
    if (problem) { showError(problem); return; }

    var payload;
    try {
      payload = PixCode.build(opts);
      $('qr').innerHTML = PixCode.makeQR(payload);
    } catch (err) {
      showError('Could not build the QR Code: ' + err.message);
      return;
    }

    $('error').hidden = true;
    $('hint').hidden = true;
    $('payload').value = payload;
    $('result').hidden = false;

    var meta = $('meta');
    meta.textContent = '';
    meta.appendChild(renderRow('Pix key', opts.key));
    meta.appendChild(renderRow('Name', opts.name));
    meta.appendChild(renderRow('City', opts.city));
    meta.appendChild(renderRow('Amount', opts.amount !== 0 ? 'R$ ' + opts.amount.toFixed(2) : 'payer chooses'));
    meta.appendChild(renderRow('Description', opts.description || '—'));
    meta.appendChild(renderRow('Transaction ID', opts.txid || '—'));
  }

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();
    render();
  });

  ['key', 'name', 'city', 'amount', 'txid', 'description'].forEach(function (id) {
    $(id).addEventListener('input', render);
  });

  function copyText(text, button, idle) {
    var done = function () {
      button.textContent = 'Copied!';
      setTimeout(function () { button.textContent = idle; }, 1600);
    };
    var fallback = function () {
      var area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
      document.body.removeChild(area);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  $('copy').addEventListener('click', function () {
    copyText($('payload').value, $('copy'), 'Copy Pix code');
  });

  // Checkout link: /checkout/<token>, so the URL shows no form values.
  $('link').addEventListener('click', function () {
    var opts = readForm();
    var problem = PixCode.validate(opts);
    if (problem) { showError(problem); return; }
    var url = window.location.origin + '/checkout/' + PixCode.encodeToken(opts);
    copyText(url, $('link'), 'Copy payment link');
  });

  $('download').addEventListener('click', function () {
    var svg = $('qr').querySelector('svg');
    if (!svg) return;
    var blob = new Blob([svg.outerHTML], { type: 'image/svg+xml' });
    var link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'pix-qr.svg';
    link.click();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 2000);
  });

  render();
})();
