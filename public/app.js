// Generator page. Two payment sources share the form:
//   Mercado Pago  -> POST /api/links, the server opens the charge on the PSP
//   own Pix key   -> the BR Code travels inside the link (no PSP involved)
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

  // Pix key kinds only change the hint and the light format check; the key
  // itself is sent to the BR Code exactly as typed.
  var KEY_TYPES = {
    random: {
      label: 'Random key',
      placeholder: 'Cole a chave aleatória (ex.: 123e4567-e89b-12d3-a456-426614174000)',
      hint: 'Paste the random key (EVP) from your bank app.',
      check: function (value) { return value.length >= 8; }
    },
    email: {
      label: 'Email',
      placeholder: 'voce@exemplo.com',
      hint: 'Use the email registered as a Pix key.',
      check: function (value) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value); }
    },
    cpf: {
      label: 'CPF / CNPJ',
      placeholder: '123.456.789-09',
      hint: 'Digits only or formatted; CPF has 11 digits, CNPJ 14.',
      check: function (value) { return /^[\d.\-/]{11,18}$/.test(value); }
    },
    phone: {
      label: 'Phone',
      placeholder: '+5511999998888',
      hint: 'Include the country code, e.g. +5511999998888.',
      check: function (value) { return /^\+?\d{10,15}$/.test(value); }
    }
  };

  var mode = 'mp';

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

  function showNote(text) {
    $('hint').textContent = text;
    $('hint').hidden = false;
  }

  function showLink(url) {
    $('error').hidden = true;
    $('hint').hidden = true;
    $('linkValue').value = url;
    $('open').href = url;
    $('result').hidden = false;
    $('linkValue').select();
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

  function setMode(next) {
    mode = next;
    $('mode-mp').setAttribute('aria-selected', mode === 'mp' ? 'true' : 'false');
    $('mode-key').setAttribute('aria-selected', mode === 'key' ? 'true' : 'false');
    $('emailField').hidden = mode !== 'mp';
    $('keyFields').hidden = mode !== 'key';
    $('email').required = mode === 'mp';
    $('key').required = mode === 'key';
    $('rname').required = mode === 'key';
    $('city').required = mode === 'key';
    $('submit').textContent = 'Generate Pix link';
    resetResult();
    $('hint').textContent = mode === 'mp'
      ? 'Fill the form and press Generate Pix link to create a payment request on Mercado Pago.'
      : 'Fill the receiver details and press Generate Pix link: the Pix code travels inside the link, and the link is saved to your dashboard.';
    if (mode === 'key') syncKeyType();
  }

  function syncKeyType() {
    var type = KEY_TYPES[$('keyType').value] || KEY_TYPES.random;
    $('key').placeholder = type.placeholder;
  }

  function currentKeyType() {
    return KEY_TYPES[$('keyType').value] || KEY_TYPES.random;
  }

  function minutes() {
    return parseInt($('expires').value, 10) || 30;
  }

  // ------------------------------------------------------------ Mercado Pago

  function createServerLink(amount, button) {
    fetch('/api/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        amount: amount,
        description: $('description').value.trim(),
        minutes: minutes(),
        payerEmail: $('email').value.trim()
      })
    })
      .then(function (response) {
        return response.json().then(function (data) { return { ok: response.ok, data: data }; });
      })
      .then(function (res) {
        if (!res.ok) throw new Error(errorMessage(res));
        showLink(res.data.url);
      })
      .catch(function (err) {
        showError(err.message || 'Could not create the payment link.');
      })
      .finally(function () {
        button.disabled = false;
        button.textContent = 'Generate Pix link';
      });
  }

  // ------------------------------------------------------------- own Pix key

  function createKeyLink(amount, button) {
    var type = currentKeyType();
    var opts = {
      key: $('key').value.trim(),
      name: $('rname').value.trim(),
      city: $('city').value.trim(),
      description: $('description').value.trim(),
      txid: '',
      amount: amount,
      expires: minutes()
    };

    if (!opts.key) { button.disabled = false; showError('Enter the Pix key.'); return; }
    if (!type.check(opts.key)) { button.disabled = false; showError('That ' + type.label + ' key does not look right.'); return; }

    var problem = PixCode.validate(opts);
    if (problem) { button.disabled = false; showError(problem); return; }

    try {
      PixCode.build(opts);
    } catch (err) {
      button.disabled = false;
      showError('Could not build the Pix code: ' + err.message);
      return;
    }

    // A fresh random id per generation keeps every link unique.
    var token = PixCode.encodeToken(opts);
    var url = window.location.origin + '/checkout/' + token;
    var unsaved = 'The link works, but it could not be saved to the dashboard.';

    // The payment page reads everything from the token, so a recording failure
    // must never lose the link itself.
    fetch('/api/key-links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: token })
    })
      .then(function (response) {
        return response.json().then(function (data) { return { ok: response.ok, data: data }; });
      })
      .then(function (res) {
        // Keep the link on the host the buyer is looking at: the Worker behind
        // the Vercel proxy only knows its own origin.
        showLink(url);
        if (!res.ok) showNote(unsaved);
      })
      .catch(function () {
        showLink(url);
        showNote(unsaved);
      })
      .finally(function () {
        button.disabled = false;
        button.textContent = 'Generate Pix link';
      });
  }

  // ------------------------------------------------------------------ submit

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();

    var amount = parseFloat($('amount').value);
    if (isNaN(amount) || amount <= 0) { showError('Enter an amount greater than zero.'); return; }

    var button = $('submit');
    button.disabled = true;
    $('error').hidden = true;

    if (mode === 'key') {
      createKeyLink(amount, button);
      return;
    }

    button.textContent = 'Creating link…';
    createServerLink(amount, button);
  });

  $('mode-mp').addEventListener('click', function () { setMode('mp'); });
  $('mode-key').addEventListener('click', function () { setMode('key'); });

  ['amount', 'description', 'expires', 'email', 'key', 'rname', 'city'].forEach(function (id) {
    $(id).addEventListener('input', resetResult);
  });

  $('keyType').addEventListener('change', function () {
    $('key').value = '';
    syncKeyType();
    resetResult();
  });

  // Say it up front when the server still has no PSP credentials.
  fetch('/api/health')
    .then(function (response) { return response.json(); })
    .then(function (health) {
      if (mode === 'mp' && health && health.psp === 'unconfigured') {
        $('hint').innerHTML = 'Mercado Pago is not configured yet: add the access token on the server. The <b>My own Pix key</b> tab works without it.';
      }
    })
    .catch(function () { /* keep the default hint */ });

  $('copy').addEventListener('click', function () {
    if (!$('linkValue').value) return;
    copyText($('linkValue').value, $('copy'), 'Copy payment link');
  });

  // "My own Pix key" is reachable as /?mode=key (the old /offline page points here).
  var requestedMode = new URLSearchParams(window.location.search).get('mode');
  setMode(requestedMode === 'key' ? 'key' : 'mp');
})();
