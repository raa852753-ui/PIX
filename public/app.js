// Generator page: asks the server to create a Pix charge on the PSP and
// returns the unique payment link for it.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var MESSAGES = {
    psp_not_configured: 'Payments are not configured yet: add the Mercado Pago access token on the server.',
    invalid_amount: 'Enter an amount greater than zero.',
    invalid_email: 'That buyer email does not look right.',
    forbidden_origin: 'This request did not come from the generator page.',
    psp_error: 'Mercado Pago refused the charge.'
  };

  function showError(message) {
    $('error').textContent = message;
    $('error').hidden = false;
    $('result').hidden = true;
    $('hint').hidden = true;
  }

  function resetResult() {
    $('error').hidden = true;
    $('result').hidden = true;
    $('hint').hidden = false;
  }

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

  function errorMessage(res) {
    var code = res.data && res.data.error;
    var base = MESSAGES[code] || 'Could not create the payment link.';
    if (code === 'psp_error' && res.data.message) base = base + ' ' + res.data.message;
    return base;
  }

  // Server-side Pix (Mercado Pago) is temporarily disabled. Only the offline
  // generator and the mock PSP flow remain available for now.
  var SERVER_SIDE_DISABLED = true;

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();

    if (SERVER_SIDE_DISABLED) {
      showError('Server-side Pix links are temporarily disabled. Use the offline generator instead.');
      return;
    }

    var amount = parseFloat($('amount').value);
    if (isNaN(amount) || amount <= 0) { showError('Enter an amount greater than zero.'); return; }

    var button = $('submit');
    button.disabled = true;
    button.textContent = 'Creating link…';
    $('error').hidden = true;

    fetch('/api/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: amount,
        description: $('description').value.trim(),
        minutes: parseInt($('expires').value, 10) || 30,
        payerEmail: $('email').value.trim()
      })
    })
      .then(function (response) {
        return response.json().then(function (data) { return { ok: response.ok, data: data }; });
      })
      .then(function (res) {
        if (!res.ok) throw new Error(errorMessage(res));
        $('error').hidden = true;
        $('hint').hidden = true;
        $('linkValue').value = res.data.url;
        $('open').href = res.data.url;
        $('result').hidden = false;
        $('linkValue').select();
      })
      .catch(function (err) {
        showError(err.message || 'Could not create the payment link.');
      })
      .finally(function () {
        button.disabled = false;
        button.textContent = 'Generate Pix link';
      });
  });

  ['amount', 'description', 'expires', 'email'].forEach(function (id) {
    $(id).addEventListener('input', resetResult);
  });

  // Say it up front when the server still has no PSP credentials.
  fetch('/api/health')
    .then(function (response) { return response.json(); })
    .then(function (health) {
      if (SERVER_SIDE_DISABLED) {
        $('hint').innerHTML = 'Server-side Pix links are temporarily disabled. Use the <a href="/offline/">offline generator</a> instead.';
      } else if (health && health.psp === 'unconfigured') {
        $('hint').innerHTML = 'Server-side Pix is not configured yet: add the Mercado Pago secrets on the server. The <a href="/offline/">offline generator</a> still works without them.';
      }
    })
    .catch(function () { /* keep the default hint */ });
  $('expires').addEventListener('change', resetResult);

  $('copy').addEventListener('click', function () {
    if (!$('linkValue').value) return;
    copyText($('linkValue').value, $('copy'), 'Copy payment link');
  });
})();
