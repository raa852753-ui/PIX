// "Any Pix QR" page: takes a Pix code made in another app — pasted, or read
// out of a QR Code image the user uploads — and turns it into a shareable
// link of the form /checkout/?c=<base64url>. The code travels in the query
// string because a whole payload does not fit in a path segment.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  function showError(message) {
    $('error').textContent = message;
    $('error').hidden = false;
    $('result').hidden = true;
    $('ok').hidden = true;
    $('hint').hidden = true;
  }

  function reset() {
    $('error').hidden = true;
    $('result').hidden = true;
    $('ok').hidden = true;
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

  function buildLink(parsed) {
    return window.location.origin + '/checkout/?c=' + PixCode.encodeCode(parsed.code);
  }

  function showResult(parsed) {
    var url = buildLink(parsed);
    $('error').hidden = true;
    $('hint').hidden = true;
    $('linkValue').value = url;
    $('open').href = url;
    $('ok').textContent = parsed.amount > 0
      ? 'Valid Pix code detected — ' + money.format(parsed.amount) + '.'
      : 'Valid Pix code detected — no fixed amount, the payer chooses it.';
    $('ok').hidden = false;
    $('result').hidden = false;
    $('linkValue').select();
  }

  // ------------------------------------------------- reading a QR image

  // The decoder is about 130 KB and most people only paste a code, so it is
  // fetched the first time an image is used and reused from cache afterwards.
  var decoder = null;
  function loadDecoder() {
    if (window.jsQR) return Promise.resolve(true);
    if (decoder) return decoder;
    decoder = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = '/vendor/jsqr.min.js';
      script.async = true;
      script.onload = function () {
        if (window.jsQR) { resolve(true); return; }
        decoder = null;
        reject(new Error('missing'));
      };
      script.onerror = function () {
        decoder = null;
        reject(new Error('network'));
      };
      document.head.appendChild(script);
    });
    return decoder;
  }

  function readImageFile(file) {
    $('dropText').textContent = 'Reading the QR Code…';
    reset();
    loadDecoder().then(function () {
      decodeImage(file);
    }, function () {
      $('dropText').textContent = 'PNG or JPG — the code is read from the picture';
      showError('Could not load the QR Code reader. Check your connection and try again.');
    });
  }

  function decodeImage(file) {
    var url = URL.createObjectURL(file);
    var image = new Image();

    image.onload = function () {
      URL.revokeObjectURL(url);
      var max = Math.max(image.naturalWidth, image.naturalHeight);
      // Small pictures are upscaled so the module grid survives, large ones are
      // capped so decoding stays fast on phones.
      var scale = max < 500 ? 1000 / max : Math.min(1, 1600 / max);
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      var context = canvas.getContext('2d');
      context.imageSmoothingEnabled = false;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      var pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      var found = window.jsQR ? jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' }) : null;

      if (!found || !found.data) {
        $('dropText').textContent = 'No QR Code found in that image — try a sharper picture.';
        showError('Could not read a QR Code from the image.');
        return;
      }

      var parsed = PixCode.parse(found.data);
      if (!parsed) {
        $('code').value = found.data;
        $('dropText').textContent = 'QR Code read, but it is not a Pix code.';
        showError('That QR Code is not a Pix code.');
        return;
      }

      $('code').value = parsed.code;
      $('dropText').textContent = 'QR Code read successfully.';
      showResult(parsed);
    };

    image.onerror = function () {
      URL.revokeObjectURL(url);
      showError('Could not open that image.');
    };

    image.src = url;
  }

  // ------------------------------------------------- events

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var parsed = PixCode.parse($('code').value);
    if (!parsed) {
      showError('That is not a valid Pix code. Paste the copy-and-paste code exactly as the other app gave it.');
      return;
    }
    showResult(parsed);
  });

  $('code').addEventListener('input', reset);

  $('file').addEventListener('change', function () {
    var file = this.files && this.files[0];
    if (!file) return;
    readImageFile(file);
    this.value = '';
  });

  var drop = $('drop');
  ['dragenter', 'dragover'].forEach(function (name) {
    drop.addEventListener(name, function (event) {
      event.preventDefault();
      drop.classList.add('over');
    });
  });
  ['dragleave', 'drop'].forEach(function (name) {
    drop.addEventListener(name, function (event) {
      event.preventDefault();
      drop.classList.remove('over');
    });
  });
  drop.addEventListener('drop', function (event) {
    var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (!file) return;
    readImageFile(file);
  });

  $('copy').addEventListener('click', function () {
    if (!$('linkValue').value) return;
    copyText($('linkValue').value, $('copy'), 'Copy link');
  });
})();
