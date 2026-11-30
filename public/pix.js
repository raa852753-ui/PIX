// Shared Pix payload logic (mirrors github.com/fonini/go-pix):
// BR Code (EMV) TLV fields + CRC16-CCITT-FALSE.
(function () {
  'use strict';

  var encoder = new TextEncoder();

  function byteLen(str) { return encoder.encode(str).length; }
  function pad2(n) { n = String(n); return n.length >= 2 ? n : '0' + n; }
  function tlv(tag, value) { return pad2(tag) + pad2(byteLen(value)) + value; }

  function serialize(map) {
    var tags = Object.keys(map).sort(function (a, b) { return Number(a) - Number(b); });
    var out = '';
    for (var i = 0; i < tags.length; i++) {
      var tag = tags[i];
      var value = map[tag];
      out += tlv(tag, value && typeof value === 'object' ? serialize(value) : String(value));
    }
    return out;
  }

  function crc16(str) {
    var bytes = encoder.encode(str);
    var crc = 0xffff;
    for (var i = 0; i < bytes.length; i++) {
      crc ^= bytes[i] << 8;
      for (var bit = 0; bit < 8; bit++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
        crc &= 0xffff;
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function runeLen(str) { return Array.from(str).length; }

  // Tag 59 holds at most 25 characters, so a longer receiver name is cut down
  // to fit instead of being rejected. A trailing space left by the cut is
  // dropped so the code never ends the name with a gap.
  function fitName(name) {
    var str = String(name || '');
    if (runeLen(str) <= 25) return str;
    return Array.from(str).slice(0, 25).join('').replace(/\s+$/, '');
  }

  function validate(opts) {
    if (!opts.key) return 'The Pix key is required.';
    if (!opts.name) return 'The receiver name is required.';
    if (!opts.city) return 'The city is required.';
    if (runeLen(opts.city) > 15) return 'The city must be at most 15 characters long.';
    if (opts.txid) {
      if (runeLen(opts.txid) > 25) return 'The transaction ID must be at most 25 characters long.';
      if (!/^[A-Za-z0-9]+$/.test(opts.txid)) return 'The transaction ID must be letters and numbers only.';
    }
    return null;
  }

  function build(opts) {
    var data = {
      '00': '01',
      '26': { '00': 'BR.GOV.BCB.PIX', '01': opts.key, '02': opts.description || '' },
      '52': '0000',
      '53': '986',
      '58': 'BR',
      '59': fitName(opts.name),
      '60': opts.city,
      '62': {
        '05': opts.txid || '***',
        '50': { '00': 'BR.GOV.BCB.BRCODE', '01': '1.0.0' }
      }
    };

    if (opts.amount !== 0 && opts.amount != null) {
      data['54'] = Number(opts.amount).toFixed(2);
    }

    var payload = serialize(data) + '6304';
    return payload + crc16(payload);
  }

  function makeQR(payload, cellSize) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
    var qr = qrcode(0, 'M');
    qr.addData(payload, 'Byte');
    qr.make();
    return qr.createSvgTag({
      cellSize: cellSize || 6,
      margin: 2,
      scalable: true,
      alt: 'Pix QR Code'
    });
  }

  // Opaque checkout token: URL-safe base64 of the charge details, so a
  // payment link looks like /checkout/xxxxxxxx and carries no readable params.
  function b64urlEncode(text) {
    var bytes = encoder.encode(text);
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64urlDecode(token) {
    var base = String(token).replace(/-/g, '+').replace(/_/g, '/');
    while (base.length % 4) base += '=';
    var binary = atob(base);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function uniqueId() {
    var bytes = new Uint8Array(9);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    var out = '';
    for (var j = 0; j < bytes.length; j++) out += bytes[j].toString(16).padStart(2, '0');
    return out;
  }

  // Each payment gets its own token (thanks to the random id), so two charges
  // with identical details still produce different, shareable URLs. `e` is the
  // expiry timestamp in ms (0 = never expires), checked on the payment page.
  function encodeToken(opts) {
    var minutes = Number(opts.expires) || 0;
    return b64urlEncode(JSON.stringify({
      k: opts.key || '',
      n: opts.name || '',
      c: opts.city || '',
      a: opts.amount || 0,
      d: opts.description || '',
      t: opts.txid || '',
      i: uniqueId(),
      e: minutes > 0 ? Date.now() + minutes * 60000 : 0
    }));
  }

  // ---------------------------------------------------------- BR Code input

  // TLV lengths count UTF-8 bytes, not characters, so the payload is walked as
  // bytes: an accented receiver name ("Açaí", "LTDA") is longer in bytes than
  // in characters and used to push every later field out of place.
  var decoder = new TextDecoder();
  function tlvMap(bytes) {
    var out = {};
    var i = 0;
    while (i + 4 <= bytes.length) {
      var d1 = bytes[i + 2] - 48;
      var d2 = bytes[i + 3] - 48;
      if (d1 < 0 || d1 > 9 || d2 < 0 || d2 > 9) return null;
      var len = d1 * 10 + d2;
      if (i + 4 + len > bytes.length) return null;
      out[String.fromCharCode(bytes[i], bytes[i + 1])] = bytes.subarray(i + 4, i + 4 + len);
      i += 4 + len;
    }
    return i === bytes.length ? out : null;
  }

  function text(bytes) { return bytes ? decoder.decode(bytes) : ''; }

  function readCode(payload) {
    if (payload.length < 24) return null;
    if (payload.slice(-8, -4) !== '6304') return null;
    if (crc16(payload.slice(0, -4)) !== payload.slice(-4).toUpperCase()) return null;

    var map = tlvMap(encoder.encode(payload));
    if (!map || text(map['00']) !== '01') return null;

    var account = map['26'] ? tlvMap(map['26']) : null;
    if (!account || text(account['00']) !== 'BR.GOV.BCB.PIX' || !text(account['01'])) return null;

    var amount = parseFloat(text(map['54']));
    return {
      code: payload,
      key: text(account['01']),
      amount: isNaN(amount) || amount < 0 ? 0 : amount,
      name: text(map['59']),
      city: text(map['60'])
    };
  }

  // Reads a Pix copy-and-paste code that was made somewhere else (another
  // bank or PSP app) and returns its details, or null when it is not a valid
  // BR Code. The CRC and the Pix account field are both checked, so a link
  // built from it can never show a broken code. Spaces inside a receiver name
  // are part of the payload, so only line breaks introduced by wrapping are
  // tried away.
  function parse(code) {
    if (typeof code !== 'string') return null;
    var raw = code.trim();
    if (!raw) return null;

    var candidates = [raw, raw.replace(/[\r\n\t]+/g, ''), raw.replace(/[\r\n\t]+/g, ' ')];
    for (var i = 0; i < candidates.length; i++) {
      var parsed = readCode(candidates[i]);
      if (parsed) return parsed;
    }
    return null;
  }

  // Link token for an existing code: /checkout/qc_<base64url of the payload>.
  function encodeCode(code) {
    var parsed = parse(code);
    return b64urlEncode(parsed ? parsed.code : String(code).trim());
  }

  function decodeCode(token) {
    try {
      return parse(b64urlDecode(token));
    } catch (e) {
      return null;
    }
  }

  function decodeToken(token) {
    if (!token) return null;
    try {
      var raw = JSON.parse(b64urlDecode(token));
      if (!raw || typeof raw !== 'object') return null;
      var amount = parseFloat(raw.a);
      var expires = Number(raw.e);
      return {
        key: raw.k || '',
        name: raw.n || '',
        city: raw.c || '',
        amount: isNaN(amount) ? 0 : amount,
        description: raw.d || '',
        txid: raw.t || '',
        expires: isNaN(expires) || expires <= 0 ? 0 : expires
      };
    } catch (e) {
      return null;
    }
  }

  window.PixCode = {
    validate: validate,
    build: build,
    makeQR: makeQR,
    parse: parse,
    encodeCode: encodeCode,
    decodeCode: decodeCode,
    encodeToken: encodeToken,
    decodeToken: decodeToken
  };
})();
