/* 담당자 전용 — 당첨 QR 스캔 · 조회 · 수령 처리 (보통은 수정할 필요 없음) */
(function () {
  'use strict';

  var C = window.EVENT_CONFIG || {};
  var PRIZES = C.prizes || [];
  var PIN_KEY = 'kmu-roulette-staff-pin';
  var $ = function (id) { return document.getElementById(id); };
  var pin = '';
  var stream = null, scanning = false, busy = false, lastCode = '', lastAt = 0;
  var current = null; // 현재 조회된 코드

  /* ---------- 유틸 ---------- */
  function store(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function normCode(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); }
  function fmtTime(t) {
    var d = new Date(t);
    if (!t || isNaN(d)) return '-';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function prizeName(r) {
    for (var i = 0; i < PRIZES.length; i++) {
      var id = PRIZES[i].id || ('gift_' + (i + 1));
      if (r.giftId && id === r.giftId) return PRIZES[i].name;
    }
    return r.prize || '(경품 정보 없음)';
  }
  function buzz(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} }

  async function api(payload) {
    if (!C.sheetUrl) throw new Error('no_sheet');
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 12000);
    try {
      payload.pin = pin;
      var res = await fetch(C.sheetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      var json = await res.json();
      if (!json.ok) { var err = new Error(json.error || 'server'); err.code = json.error; throw err; }
      return json;
    } finally { clearTimeout(timer); }
  }
  function errText(e) {
    if (e && e.code === 'pin_locked') return 'PIN 을 여러 번 틀려 잠시 잠겼어요. 10분 뒤 다시 시도해 주세요.';
    if (e && e.code === 'bad_pin') return 'PIN 이 맞지 않아요.';
    if (e && e.code === 'old_code') return '이전 결과의 코드라 수령 처리할 수 없어요.';
    if (e && e.message === 'no_sheet') return 'config.js 에 시트 주소(sheetUrl)가 없어요.';
    return '연결이 원활하지 않아요. 잠시 후 다시 시도해 주세요.';
  }

  /* ---------- 화면 ---------- */
  function show(name) {
    $('screen-pin').hidden = name !== 'pin';
    $('screen-scan').hidden = name !== 'scan';
    if (name !== 'scan') stopCam();
  }

  /* ---------- 1. PIN ---------- */
  async function tryPin(p, silent) {
    pin = p;
    try {
      await api({ action: 'staffPing' });
      store(PIN_KEY, p);
      show('scan');
      return true;
    } catch (e) {
      pin = '';
      if (e && (e.code === 'bad_pin' || e.code === 'pin_locked')) store(PIN_KEY, null);
      if (!silent) $('pinError').textContent = errText(e);
      show('pin');
      return false;
    }
  }

  /* ---------- 2. 카메라 스캔 ---------- */
  async function startCam() {
    if (stream) return;
    $('scanError').textContent = '';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      var v = $('video');
      v.srcObject = stream;
      await v.play();
      v.hidden = false; $('camFrame').hidden = false; $('camMsg').hidden = true;
      scanning = true;
      requestAnimationFrame(loop);
    } catch (e) {
      stream = null;
      $('camMsg').hidden = false;
      $('scanError').textContent = '카메라를 켤 수 없어요. 브라우저의 카메라 권한을 허용하거나, 당첨코드를 직접 입력해 주세요.';
    }
  }
  function stopCam() {
    scanning = false;
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    $('video').hidden = true; $('camFrame').hidden = true; $('camMsg').hidden = false;
  }
  function loop() {
    if (!scanning) return;
    var v = $('video');
    // 결과 카드가 떠 있는 동안에는 스캔 멈춤 → [다음 스캔]으로 재개
    if (!busy && $('stResult').hidden && v.readyState >= 2 && v.videoWidth) {
      var cv = $('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
      var w = 480, h = Math.round(v.videoHeight * (480 / v.videoWidth));
      cv.width = w; cv.height = h;
      ctx.drawImage(v, 0, 0, w, h);
      var img = ctx.getImageData(0, 0, w, h);
      var hit = window.jsQR ? window.jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' }) : null;
      if (hit && hit.data) {
        var code = normCode(hit.data);
        var now = Date.now();
        if (code.length >= 4 && !(code === lastCode && now - lastAt < 4000)) {
          lastCode = code; lastAt = now;
          buzz(60);
          lookup(code);
        }
      }
    }
    requestAnimationFrame(loop);
  }

  /* ---------- 조회 · 수령 처리 ---------- */
  function setState(kind, badge, msg) {
    var box = $('stResult');
    box.className = 'card result st-result ' + kind;
    $('stBadge').className = 'badge ' + kind;
    $('stBadge').textContent = badge;
    $('stMsg').textContent = msg || '';
    $('stMsg').hidden = !msg;
    box.hidden = false;
  }
  function fill(r) {
    $('stPrize').textContent = prizeName(r);
    $('stCode').textContent = r.code || '-';
    $('stPhone').textContent = r.phoneTail ? '****-' + r.phoneTail : '-';
    $('stTime').textContent = fmtTime(r.time);
    $('stCount').textContent = (r.count || 1) + '회';
    $('stRecv').textContent = fmtTime(r.receivedAt);
    $('stRecvRow').hidden = !r.received;
    $('stMeta').hidden = false;
  }

  async function lookup(code) {
    if (busy) return;
    busy = true; current = null;
    $('scanError').textContent = '';
    $('receiveBtn').hidden = true;
    setState('warn', '조회 중…', '');
    $('stPrize').textContent = code; $('stMeta').hidden = true;
    try {
      var r = await api({ action: 'lookup', code: code });
      if (!r.found) {
        buzz([80, 60, 80]);
        $('stPrize').textContent = code;
        setState('no', '등록되지 않은 코드', '시트에 없는 당첨코드예요. 학부모 화면의 코드를 다시 확인해 주세요.');
      } else if (r.oldCode) {
        buzz([80, 60, 80]);
        fill(r);
        setState('warn', '이전 결과의 코드', '다시 도전해서 결과가 바뀌었어요. 학부모에게 최신 결과 화면의 QR 을 보여달라고 안내해 주세요. (아래는 최신 결과)');
      } else if (r.received) {
        buzz([80, 60, 80]);
        fill(r);
        setState('no', '이미 수령함', '이 번호는 이미 경품을 받았어요.');
      } else {
        fill(r);
        current = r.code;
        setState('ok', '수령 가능', '번호 뒷자리를 확인한 뒤 경품을 드리고 [수령 처리]를 눌러 주세요.');
        $('receiveBtn').hidden = false;
      }
    } catch (e) {
      $('stResult').hidden = true;
      $('scanError').textContent = errText(e);
      if (e && (e.code === 'bad_pin' || e.code === 'pin_locked')) { store(PIN_KEY, null); $('pinError').textContent = errText(e); show('pin'); }
    } finally {
      busy = false;
    }
  }

  async function receive() {
    if (!current || busy) return;
    busy = true;
    var btn = $('receiveBtn');
    btn.disabled = true; btn.textContent = '처리 중…';
    try {
      var r = await api({ action: 'receive', code: current });
      fill(r);
      btn.hidden = true;
      if (r.already) setState('no', '이미 수령함', '다른 기기에서 먼저 수령 처리됐어요.');
      else { buzz(120); setState('ok', '수령 처리 완료', '시트의 수령확인에 체크됐어요. 이 번호는 더 이상 재도전할 수 없어요.'); }
      current = null;
    } catch (e) {
      $('scanError').textContent = errText(e);
    } finally {
      btn.disabled = false; btn.textContent = '수령 처리';
      busy = false;
    }
  }

  function next() {
    current = null; lastCode = '';
    $('stResult').hidden = true;
    $('code').value = '';
    $('scanError').textContent = '';
    window.scrollTo(0, 0);
  }

  /* ---------- 시작 ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    $('eyebrow').textContent = C.eyebrow || '';
    $('pageTitle').textContent = C.staffTitle || '경품 수령 확인';

    $('pinForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var p = $('pin').value.trim();
      if (!p) { $('pinError').textContent = 'PIN 을 입력해 주세요.'; return; }
      var b = $('pinBtn'); b.disabled = true; b.textContent = '확인 중…';
      $('pinError').textContent = '';
      await tryPin(p, false);
      b.disabled = false; b.textContent = '확인';
      $('pin').value = '';
    });

    $('camBtn').addEventListener('click', startCam);
    $('codeForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var c = normCode($('code').value);
      if (c.length < 4) { $('scanError').textContent = '당첨코드 4자리를 입력해 주세요.'; return; }
      lookup(c);
    });
    $('code').addEventListener('input', function () { $('code').value = normCode($('code').value); });
    $('receiveBtn').addEventListener('click', receive);
    $('nextBtn').addEventListener('click', next);
    $('logoutBtn').addEventListener('click', function () {
      store(PIN_KEY, null); pin = ''; next(); show('pin');
    });

    var saved = load(PIN_KEY);
    if (saved) tryPin(saved, true); else show('pin');
  });
})();
