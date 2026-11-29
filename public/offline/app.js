// Generator page: turns the form into a unique shareable payment link.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  function readForm() {
    var amount = parseFloat($('amount').value);
    var expires = parseInt($('expires').value, 10);
    return {
      key: $('key').value.trim(),
      name: $('name').value.trim(),
      city: $('city').value.trim(),
      description: $('description').value,
      txid: $('txid').value.trim(),
      amount: isNaN(amount) ? 0 : amount,
      expires: isNaN(expires) ? 0 : expires
    };
  }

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

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();

    var opts = readForm();
    var problem = PixCode.validate(opts);
    if (problem) { showError(problem); return; }

    // Build the payload once so an invalid charge never produces a link.
    try {
      PixCode.build(opts);
    } catch (err) {
      showError('Could not build the Pix code: ' + err.message);
      return;
    }

    // Every generation gets a fresh id, so each payment has its own URL.
    var url = window.location.origin + '/checkout/' + PixCode.encodeToken(opts);

    $('error').hidden = true;
    $('hint').hidden = true;
    $('linkValue').value = url;
    $('open').href = url;
    $('result').hidden = false;
    $('linkValue').select();
  });

  ['key', 'name', 'city', 'amount', 'txid', 'description', 'expires'].forEach(function (id) {
    $(id).addEventListener('input', resetResult);
  });

  $('copy').addEventListener('click', function () {
    if (!$('linkValue').value) return;
    copyText($('linkValue').value, $('copy'), 'Copy payment link');
  });
})();
