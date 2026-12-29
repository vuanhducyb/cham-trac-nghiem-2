/* app.js: giao diện app chấm trắc nghiệm. Dữ liệu (sổ điểm, đáp án, kết quả, ảnh phiếu) chỉ nằm trong trình duyệt của máy đang dùng. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var LS = 'ctnb.state.v1', T = OMR.TPL;
  var state, imgs = {}, cur = null, queue = [], busy = false, idb = null, lastSaved = [];
  var naming = 0, fails = [], pimg = {}, seq = 0;      // naming: số phiếu đang chờ AI đọc tên; fails: ảnh không đọc được; pimg: ảnh của phiếu chờ xem lại
  var dlPromise = (window.claude && window.claude.use) ? window.claude.use('downloads') : null;
  var IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // ghép hai máy: chỉ có ở bản chạy độc lập, khi trang đã nạp thư viện PeerJS và thư viện vẽ mã QR
  var CAN_PAIR = !window.claude && !!window.Peer && !!window.qrcode && !!window.RTCPeerConnection && !!document.getElementById('pairCard');
  var pair = { peer: null, conns: [], status: 'off', err: '' };      // máy này nạp dữ liệu, chờ điện thoại ghép vào
  var link = { peer: null, conn: null, status: 'off', timer: 0 };     // máy này chỉ chụp phiếu, nối tới máy nạp dữ liệu
  // tự nhận tên bằng AI: chỉ ở bản chạy độc lập (trang trong Claude không gọi được máy chủ ngoài)
  var AI_OK = !window.claude && !!window.fetch;
  // App mở trong Claude: nhờ chính Claude đọc họ tên viết tay (dùng tài khoản Claude của người đang mở, không cần khoá API)
  var claudeAsk = null, claudeImg = false, cQueue = [], cRun = 0, CLAUDE_CONF = { claude: true };
  if (window.claude && window.claude.use) {
    try {
      window.claude.use('sample').then(function (sm) {
        if (!sm) return;
        claudeAsk = sm;
        return Promise.resolve(sm.limits ? sm.limits() : null).then(function (l) { claudeImg = !!(l && l.images); }, function () { claudeImg = false; });
      }).then(function () { if (state) renderAll(); }, function () {});
    } catch (e) {}
  }
  function claudeRun(fn) {               // mỗi lúc chỉ hỏi Claude nhiều nhất 2 câu, phần còn lại xếp hàng
    return new Promise(function (ok, no) { cQueue.push({ fn: fn, ok: ok, no: no }); claudePump(); });
  }
  function claudePump() {
    if (cRun >= 2 || !cQueue.length) return;
    var j = cQueue.shift(); cRun++;
    var done = function () { cRun--; claudePump(); };
    try { j.fn().then(function (v) { j.ok(v); done(); }, function (e) { j.no(e); done(); }); } catch (e) { j.no(e); done(); }
    claudePump();
  }
  function dataBlob(url) { var b = atob(url.split(',')[1]), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Blob([u], { type: 'image/jpeg' }); }
  var VER = (/[?&]v=([0-9a-f]+)/.exec((document.currentScript && document.currentScript.src) || '') || [])[1] || '', bootAt = Date.now();
  var VERNAME = (function () { var m = document.querySelector('meta[name="ctn-ver"]'); return m ? m.getAttribute('content') || '' : ''; })();
  var AI_API = 'https://generativelanguage.googleapis.com/v1beta', AI_MODEL = 'gemini-3.8-flash', aiFails = 0, aiPauseUntil = 0;
  var DL_OK = 'gif png jpg jpeg webp mp4 webm txt json md docx pptx epub csv ttf html svg pdf xlsx zip'.split(' ');

  function fresh() { return { v: 1, cls: null, col: null, key: null, pts: { p1: 0.25, p2: 0.25, p2mode: 'each', p3: 0.5 }, results: {}, books: [], arch: {}, tab: 'setup' }; }

  /* ---------- tiện ích ---------- */
  function el(tag, props, kids) {
    var e = document.createElement(tag), k;
    if (props) for (k in props) { if (k === 'text') e.textContent = props[k]; else if (k === 'on') { for (var ev in props.on) e.addEventListener(ev, props.on[ev]); } else if (k in e && k !== 'list') e[k] = props[k]; else e.setAttribute(k, props[k]); }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function num(s) { var t = String(s == null ? '' : s).replace(',', '.').trim(); if (!/^-?\d*\.?\d+$/.test(t)) return null; return parseFloat(t); }
  function fmt(v) { return (v === null || v === undefined) ? '–' : String(Math.round(v * 100) / 100).replace('.', ','); }
  function round1(v) { return Math.round((v + 1e-9) * 10) / 10; }
  function round2(v) { return Math.round((v + 1e-9) * 100) / 100; }      // chỉ khử sai số của phép cộng số thập phân, không làm tròn điểm
  function toB64(u8) { var s = ''; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function fromB64(b) { var s = atob(b), u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  function readFile(f) { return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(new Uint8Array(r.result)); }; r.onerror = function () { no(new Error('Không đọc được file.')); }; r.readAsArrayBuffer(f); }); }
  function persist() { try { localStorage.setItem(LS, JSON.stringify(state)); } catch (e) {} }
  var toastTimer = 0;
  function toast(msg, ms) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3200); }
  // Danh sách nút không đổi thì không dựng lại: dựng lại giữa lúc đang chạm (ví dụ vừa sửa ô điểm rồi chạm ngay vào một nút) làm mất lần chạm đó.
  function sameSig(box, sig) { if (box._sig === sig && box.firstChild) return true; box._sig = sig; return false; }
  function toastAdd(msg, ms) { var t = $('toast'); toast((t.hidden || !t.textContent ? '' : t.textContent + ' ') + msg, ms); }      // nối vào thông báo đang hiện, không đè mất
  var askQueue = Promise.resolve();
  function ask(msg, yes) {           // hộp hỏi lại dựng trong trang (confirm() của trình duyệt không dùng được ở mọi nơi); hỏi lần lượt từng câu
    var run = function () { return askNow(msg, yes); }, p = askQueue.then(run, run);
    askQueue = p; return p;
  }
  function askNow(msg, yes) {
    return new Promise(function (ok) {
      $('dlgMsg').textContent = msg; $('dlgYes').textContent = yes || 'Đồng ý'; $('dlg').hidden = false;
      function done(v) { $('dlg').hidden = true; $('dlgYes').onclick = $('dlgNo').onclick = null; ok(v); }
      $('dlgYes').onclick = function () { done(true); }; $('dlgNo').onclick = function () { done(false); };
      $('dlgYes').focus();
    });
  }

  /* ---------- lưu ảnh phiếu (IndexedDB, có thì dùng) ---------- */
  function idbOpen() { return new Promise(function (ok) { try { var rq = indexedDB.open('ctnb', 1); rq.onupgradeneeded = function () { rq.result.createObjectStore('img'); }; rq.onsuccess = function () { idb = rq.result; ok(); }; rq.onerror = function () { ok(); }; } catch (e) { ok(); } }); }
  function idbDo(mode, fn) { try { if (idb) fn(idb.transaction('img', mode).objectStore('img')); } catch (e) {} }
  // ghi có báo kết quả: false khi trình duyệt không cho ghi nữa (hết chỗ)
  function idbPut(key, val) {
    return new Promise(function (ok) {
      try { if (!idb) return ok(false); var tx = idb.transaction('img', 'readwrite'); tx.oncomplete = function () { ok(true); }; tx.onerror = tx.onabort = function () { ok(false); }; tx.objectStore('img').put(val, key); }
      catch (e) { ok(false); }
    });
  }
  function idbClearImgs(keep) {        // xoá ảnh phiếu đang chấm, giữ lại file sổ điểm chung ("book:"), kho ảnh đã cất ("a:") và các khoá trong keep
    keep = keep || [];
    idbDo('readwrite', function (st) {
      var rq = st.openCursor();
      rq.onsuccess = function () { var cu = rq.result; if (!cu) return; var k = String(cu.key); if (k.indexOf('book:') !== 0 && k.indexOf('a:') !== 0 && keep.indexOf(k) < 0) cu.delete(); cu.continue(); };
    });
  }
  function idbGet(k) { return new Promise(function (ok) { try { if (!idb) return ok(null); var rq = idb.transaction('img').objectStore('img').get(k); rq.onsuccess = function () { ok(rq.result || null); }; rq.onerror = function () { ok(null); }; } catch (e) { ok(null); } }); }

  /* ---------- chấm điểm ---------- */
  function sameAnswer(a, b) {
    var x = num(a), y = num(b);
    if (x !== null && y !== null) return Math.abs(x - y) < 1e-9;
    return String(a).trim() !== '' && String(a).trim() === String(b).trim();
  }
  /* Đề chỉ có MỘT mã (file đáp án chỉ có một cột mã đề): không cần tô mã đề trên phiếu. App chấm thẳng theo đáp án duy nhất đó,
     bỏ qua những gì đọc được ở ô mã đề (kể cả tô sai, tô thiếu, không tô). Đề từ hai mã trở lên thì vẫn phải có mã đề đúng. */
  function oneCode() { var k = state.key; return k && k.codes && k.codes.length === 1 ? String(k.codes[0]) : ''; }
  function madeOf(res) { return oneCode() || (res ? res.made : '') || ''; }      // mã đề dùng để chấm và để hiển thị
  function keyOf(res) { return state.key && res ? state.key.keys[madeOf(res)] || null : null; }
  function grade(res) {
    var k = keyOf(res); if (!k) return null;
    var p = state.pts, n1 = 0, n2 = 0, n3 = 0, s2 = 0, i, j;
    for (i = 0; i < k.p1.length; i++) if (res.p1[i] === k.p1[i]) n1++;
    for (i = 0; i < k.p2.length; i++) {
      var c = 0; for (j = 0; j < k.p2[i].length; j++) if (res.p2[i][j] === k.p2[i][j]) c++;
      n2 += c; s2 += p.p2mode === 'ladder' ? [0, 0.1, 0.25, 0.5, 1][Math.min(4, c)] : c * p.p2;
    }
    for (i = 0; i < k.p3.length; i++) if (sameAnswer(res.p3[i], k.p3[i])) n3++;
    return { n1: n1, n2: n2, n3: n3, tn: Math.round((n1 * p.p1 + s2 + n3 * p.p3) * 100) / 100 };
  }
  function total(res) { var g = grade(res); return g ? round2(g.tn + (res.tl || 0)) : null; }       // điểm ghi sổ = trắc nghiệm + tự luận, giữ nguyên không làm tròn
  function maxTN() {
    if (!state.key) return null;
    var p = state.pts, k = state.key, ideas = 0, f = k.keys[k.codes[0]];
    f.p2.forEach(function (q) { ideas += q.length; });
    return Math.round((k.n1 * p.p1 + (p.p2mode === 'ladder' ? k.n2 : ideas * p.p2) + k.n3 * p.p3) * 100) / 100;
  }
  function student(stt) { return state.cls ? state.cls.students.filter(function (s) { return s.stt === stt; })[0] || null : null; }
  function colKey(c) { return c.id !== undefined ? c.id : c.c; }
  function colOf() { return state.cls && state.col !== null ? state.cls.columns.filter(function (c) { return colKey(c) === state.col; })[0] || null : null; }
  function isBook() { return !!(state.cls && state.cls.kind === 'chung'); }
  // Sổ điểm có cột số báo danh: tìm học sinh theo đúng số báo danh tô trên phiếu.
  function hasSbd() { return !!(state.cls && state.cls.students.some(function (st) { return !!st.sbd; })); }
  function bySbd(sbd) { var L = state.cls.students; for (var i = 0; i < L.length; i++) if (L[i].sbd && L[i].sbd === sbd) return L[i]; return null; }
  function nearSbd(sbd) {                // đọc thiếu chắc một chữ số: chỉ nhận khi trong lớp có đúng một số báo danh lệch nhiều nhất một chữ số
    var hit = null, n = 0;
    state.cls.students.forEach(function (st) {
      if (!st.sbd || st.sbd.length !== sbd.length) return;
      var d = 0; for (var i = 0; i < sbd.length; i++) if (sbd.charAt(i) !== st.sbd.charAt(i)) d++;
      if (d <= 1) { hit = st; n++; }
    });
    return n === 1 ? hit : null;
  }
  function sbdOtherClass(sbd) {          // số báo danh thuộc lớp khác trong các sổ điểm chung đã nạp
    if (!/^\d+$/.test(sbd || '')) return '';
    var oth = state.cls && state.cls.others;            // máy chụp phiếu: danh sách số báo danh các lớp khác do máy tính gửi sang
    if (oth) for (var i = 0; i < oth.length; i++) if (oth[i].sbd.indexOf(sbd) >= 0) return oth[i].lop;
    if (!state.books) return '';
    for (var b = 0; b < state.books.length; b++) for (var c = 0; c < state.books[b].classes.length; c++) {
      var k = state.books[b].classes[c];
      if (state.cls && k.lop === state.cls.lop) continue;
      if (k.parts[0].students.some(function (st) { return st.sbd === sbd; })) return k.lop;
    }
    return '';
  }
  function ready() { return !!(state.cls && state.col !== null && state.key) && (state.remote ? !state.remote.need : !keyWarn()); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayOf(t) { var d = new Date(t || 0); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function dayVN(t) { var d = new Date(t); return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear(); }
  /* Đáp án chỉ được dùng ngay khi nạp trong ngày hôm nay. Đáp án nạp từ hôm trước (kể cả đáp án đã lưu theo khối) phải được thầy cô bấm xác nhận
     một lần trong ngày, để không chấm nhầm kỳ kiểm tra mới bằng đáp án của kỳ trước (mã đề thường trùng nhau). */
  function keyFresh(k) { k = k || state.key; if (!k) return false; var td = dayOf(Date.now()); return (!!k.at && dayOf(k.at) === td) || k.ok === td; }
  /* Đáp án có vẻ của khối khác với lớp đang chấm (ví dụ mã đề 7001…7006 hoặc tên file "… TIN HỌC 7 …" mà lớp là 9G): không cho chấm cho tới khi
     thầy cô xác nhận hoặc nạp đáp án đúng. Chỉ đoán được khi mọi mã đề có 4 chữ số bắt đầu bằng số khối, hoặc tên file có đúng một số khối 6–9. */
  function keyGrade(k) {
    if (!k || (window.CTN_TEST && window.CTN_TEST.noGradeCheck)) return '';
    var c = (k.codes || []).map(String), d = c.length && c.every(function (x) { return /^[6-9]\d{3}$/.test(x) && x[0] === c[0][0]; }) ? c[0][0] : '';
    if (d) return d;
    var set = {}, re = /(^|[^0-9])([6-9])(?![0-9])/g, m, name = String(k.fileName || '').replace(/\.[^.]+$/, '');
    while ((m = re.exec(name))) set[m[2]] = 1;
    var ks = Object.keys(set); return ks.length === 1 ? ks[0] : '';
  }
  function clsGrade() { var m = /^\s*(\d{1,2})/.exec((state.cls && state.cls.lop) || ''); return m ? m[1] : ''; }
  // Lý do đáp án đang có chưa được dùng ngay: { kind: 'grade' | 'old', text, btn }; null = dùng được
  function keyWarn() {
    var k = state.key; if (!k || !state.cls || state.col === null || state.remote) return null;
    var g = clsGrade(), h = keyGrade(k);
    if (g && h && g !== h && k.okFor !== 'g' + g) return { kind: 'grade', hint: h, text: 'Đáp án đang dùng (file ' + (k.fileName || 'không rõ tên') + ', mã đề ' + k.codes[0] + (k.codes.length > 1 ? '…' + k.codes[k.codes.length - 1] : '') + ') có vẻ là đáp án của KHỐI ' + h + ', nhưng lớp đang chấm là ' + state.cls.lop + '. Hãy nạp đúng đáp án của khối ' + g + '. Chỉ bấm nút dưới nếu chắc chắn đây đúng là đáp án của lớp này.', btn: 'Vẫn dùng đáp án này cho khối ' + g };
    if (!keyFresh(k)) return { kind: 'old', text: 'Đáp án đang dùng ' + (k.at ? 'nạp từ ngày ' + dayVN(k.at) : 'đã nạp từ trước') + ' (file ' + (k.fileName || 'không rõ tên') + '), không phải nạp hôm nay. Nếu đây là kỳ kiểm tra khác, hãy nạp đáp án mới. Nếu vẫn đúng đề này, bấm nút dưới.', btn: 'Vẫn dùng đáp án này hôm nay' };
    return null;
  }
  function keyConfirm() {
    var w = keyWarn(); if (!w) return; var saved = state.keyFor && state.keys && state.keys[state.keyFor];
    if (w.kind === 'grade') { state.key.okFor = 'g' + clsGrade(); if (saved) saved.okFor = state.key.okFor; }
    else { var td = dayOf(Date.now()); state.key.ok = td; if (saved) saved.ok = td; }
    persist(); renderAll(); repend(); lastSig = ''; lastNeed = ''; pairSync();
  }
  function keyLine() {
    var k = state.key; if (!k) return ''; var m = maxTN();
    return 'Đáp án: ' + (k.fileName || 'không rõ tên file') + (k.at ? ' · nạp ngày ' + dayVN(k.at) : '') + ' · ' + k.codes.length + ' mã đề ' + k.codes[0] + (k.codes.length > 1 ? '…' + k.codes[k.codes.length - 1] : ' (đề một mã: không cần tô mã đề trên phiếu)') + ' · trắc nghiệm tối đa ' + (m === null ? '?' : fmt(m)) + ' điểm';
  }
  function elsewhere(stt) { return !!(state.remote && state.remote.done && state.remote.done.indexOf(stt) >= 0 && !state.results[stt]); }   // máy khác đã chấm em này
  function doneCount() { return state.cls ? state.cls.students.filter(function (s) { return state.results[s.stt] || elsewhere(s.stt); }).length : 0; }
  function localCount() { return Object.keys(state.results).length; }
  function relevantFlags(res) {
    var k = state.key; if (!k) return res.flags || [];
    var one = !!oneCode();      // đề một mã: các cảnh báo ở ô mã đề không còn ý nghĩa
    return (res.flags || []).filter(function (f) { return f.part === 'sbd' || (f.part === 'made' && !one) || (f.part === 'p1' && f.q < k.n1) || (f.part === 'p2' && f.q < k.n2) || (f.part === 'p3' && f.q < k.n3); });
  }
  function needLook(f) { return f.kind !== 'erased'; }      // vết tẩy chỉ là ghi chú, không bắt giáo viên xem lại
  function flagText(f) {
    var kind = { multi: 'tô nhiều ô', faint: 'tô kín nhưng mờ, đã lấy ô đậm nhất', erased: 'có vết tẩy, đã lấy ô đậm hơn' }[f.kind] || f.kind;
    var o = f.which === undefined ? '' : f.part === 'p1' ? ' ' + 'ABCD'[f.which] : f.part === 'p2' ? ' ' + ['Đúng', 'Sai'][f.which] : (f.part === 'sbd' || f.part === 'made') ? ' số ' + f.which : '';
    if (f.kind === 'partial') kind = 'ô' + o + ' tô chưa kín, vẫn tính là đã tô. Thầy cô xem lại ảnh';
    if (f.kind === 'half') kind = 'ô' + o + ' có nét tô nhưng chỉ khoảng nửa ô, KHÔNG tính là đã tô. Thầy cô xem ảnh, nếu em có tô thì sửa lại';
    if (f.kind === 'second') kind = 'ô' + o + ' cũng được tô (nhạt hơn), app đang lấy ô đậm nhất. Thầy cô xem ảnh, nếu em tô hai ô thì sửa lại';
    if (f.part === 'sbd') return 'Số báo danh, cột ' + (f.q + 1) + ': ' + kind;
    if (f.part === 'made') return 'Mã đề, cột ' + (f.q + 1) + ': ' + kind;
    if (f.part === 'p1') return 'Phần I câu ' + (f.q + 1) + ': ' + kind + (f.kind === 'multi' ? ' (tính sai)' : '');
    if (f.part === 'p2') return 'Phần II câu ' + (f.q + 1) + 'abcd'[f.sub] + ': ' + kind + (f.kind === 'multi' ? ' (tính sai)' : '');
    return 'Phần III câu ' + (f.q + 1) + ', cột ' + (f.sub + 1) + ': ' + kind;
  }

  /* ---------- thẻ Thiết lập ---------- */
  function renderSetup() {
    var c = state.cls, k = state.key, rm = !!state.remote;
    ['st1', 'st2', 'st3', 'st4', 'sbdNote'].forEach(function (id) { if ($(id)) $(id).hidden = rm; });
    renderPair(); renderAi();
    $('libErr').hidden = !!window.XLSX;
    $('st1').classList.toggle('done', !!c); $('st1state').hidden = !c;
    if (c) $('st1state').textContent = (c.lop ? 'Lớp ' + c.lop + ' · ' : '') + c.students.length + ' học sinh · ' + c.fileName;
    var books = state.books || [], lb = $('lops'); $('st1note').hidden = !!c || !!books.length;
    $('btnCls').textContent = c || books.length ? 'Nạp thêm hoặc đổi file sổ điểm' : 'Chọn file sổ điểm';
    lb.hidden = $('lopsH').hidden = $('btnBooksClear').hidden = !books.length || rm; if (rm || !books.length) { lb.textContent = ''; lb._sig = ''; }
    if (!rm && books.length) khoiList(lb, khoiGroups(function (bk, k) { return { lop: k.lop, sub: k.parts[0].students.length + ' HS', on: !!(c && c.kind === 'chung' && c.bookId === bk.id && c.lop === k.lop) }; })
      .map(function (g) { return { id: g.id, title: g.title, tag: g.tag, list: g.list }; }), uiKhoi, function (id) { uiKhoi = id; renderSetup(); }, function (id, lop) { pickClass(id.split('|')[0], lop, true, true); });
    if ($('sbdNote')) {
      var si = c && c.kind === 'chung' && !rm ? c.sbdInfo : null; $('sbdNote').hidden = !si;
      if (si) $('sbdNote').textContent = si.src
        ? 'Sổ vnEdu không có số báo danh: app lấy số báo danh từ Sổ điểm chung của lớp ' + c.lop + ' đã nạp, khớp theo họ tên được ' + si.n + '/' + si.total + ' em.' + (si.n < si.total ? ' Phiếu của em chưa khớp sẽ vào "Cần xem lại" để thầy cô chọn tên.' : '')
        : 'Sổ vnEdu không có số báo danh. Thầy cô nạp thêm file "Sổ điểm chung" của khối ' + gradeOf(c.lop) + ' ở bước 1 để app nhận học sinh theo số báo danh trên phiếu. Nếu không nạp, mỗi phiếu thầy cô phải tự chọn tên (hoặc bật đọc tên bằng AI).';
    }
    var bf = $('bookFiles');
    if (bf) {
      bf.hidden = !books.length || rm;
      if (!sameSig(bf, JSON.stringify([rm, books.map(function (bk) { return [bk.id, bk.fileName, bookTitle(bk), !!bk.dirty, !!bk.noStore]; })]))) { bf.textContent = ''; if (!rm) books.forEach(function (bk) {
        bf.appendChild(el('div', { className: 'archrow' }, [
          el('div', { className: 'nm' }, [el('b', null, [document.createTextNode(bookTitle(bk) + ' '), bk.noStore ? el('span', { className: 'pill bad', text: 'chưa lưu được vào máy, tải về ngay' }) : (bk.dirty ? el('span', { className: 'pill warn', text: 'có điểm chưa tải về' }) : null)]), el('small', { text: bk.fileName })]),
          el('button', { className: 'btn', type: 'button', text: 'Tải file', 'aria-label': 'Tải file sổ điểm ' + bookTitle(bk), on: { click: function () { bookDownload(bk.id); } } })]));
      }); }
    }
    var box = $('cols');
    $('st2note').hidden = !!c; $('st2').classList.toggle('done', state.col !== null);
    var subOf = function (col) { return c.kind === 'chung' ? (col.kind === 'tn' ? (col.tl !== null ? 'cột TN và TL' : 'cột TN') : 'một cột') + ' · ' + (col.filled ? col.filled + ' điểm' : 'trống') : (col.filled ? col.filled + ' điểm' : 'trống') + (col.hidden ? ' · ẩn' : ''); };
    var colSig = JSON.stringify(c ? [c.fileName, c.lop || '', state.col, c.columns.map(function (col) { return [colKey(col), col.label, subOf(col)]; })] : null);
    if (!c) { box.textContent = ''; box._sig = ''; }
    else if (!sameSig(box, colSig)) { box.textContent = ''; c.columns.forEach(function (col) {
      var sub = subOf(col);
      box.appendChild(el('button', { className: 'chip', type: 'button', role: 'radio', 'aria-checked': String(state.col === colKey(col)), on: { click: function () { pickCol(col); } } },
        [el('b', { text: col.label }), el('small', { text: sub })]));
    }); }
    var cc = colOf(); $('colWarn').hidden = !(cc && cc.filled);
    if (cc && cc.filled) $('colWarn').textContent = 'Cột ' + cc.label + (isBook() && cc.kind === 'tn' ? ' (TN)' : '') + ' đang có ' + cc.filled + ' điểm. Khi lưu, điểm của những em đã chấm sẽ ghi đè lên điểm cũ; các em chưa chấm giữ nguyên.';
    $('st3').classList.toggle('done', !!k); $('st3note').hidden = !!k; $('st3state').hidden = !k;
    if (k) $('st3state').textContent = (state.keyFor && state.keys && state.keys[state.keyFor] ? 'Đang dùng đáp án của ' + keyTitle(state.keyFor) + (k.fileName ? ' (file ' + k.fileName + ')' : '') + ': ' : '') + k.codes.length + ' mã đề: ' + k.codes.join(', ') + ' · Phần I ' + k.n1 + ' câu · Phần II ' + k.n2 + ' câu · Phần III ' + k.n3 + ' câu' + (k.codes.length === 1 ? ' · Đề một mã: học sinh không cần tô mã đề, app chấm thẳng theo đáp án này' : '');
    $('btnKey').textContent = k ? 'Đổi file đáp án' : 'Chọn file đáp án'; renderKeys();
    $('pt1').value = fmt(state.pts.p1); $('pt2').value = fmt(state.pts.p2); $('pt3').value = fmt(state.pts.p3); $('pt2mode').value = state.pts.p2mode;
    $('pt2').disabled = state.pts.p2mode === 'ladder'; $('st4').classList.toggle('done', !!k);
    var m = maxTN(); $('ptMax').textContent = 'Điểm trắc nghiệm tối đa: ' + (m === null ? 'chưa có đáp án' : fmt(m));
    $('btnStart').disabled = !ready();
    if ($('keyOldS')) { var ko = keyWarn(); $('keyOldS').hidden = !ko; if (ko) { $('keyOldSTxt').textContent = ko.text; $('btnKeyOkS').textContent = ko.btn; } }
  }
  /* Sổ điểm chung toàn trường (.xlsx): một file có nhiều lớp, mỗi lớp có cột số báo danh và, với từng môn, cột TN và cột TL.
     File được giữ trong app (IndexedDB của máy này). Điểm từng lớp ghi dồn vào chính file đó, tải về vẫn là file gốc có thêm điểm. */
  var bookMem = {};
  function bookGet(id) { return bookMem[id] ? Promise.resolve(bookMem[id]) : idbGet('book:' + id).then(function (u) { if (u) bookMem[id] = u; return u; }); }
  function bookPut(id, u8) {              // giữ file trong phiên làm việc và lưu vào bộ nhớ của trình duyệt; không lưu được (hết chỗ...) thì báo, không im lặng
    bookMem[id] = u8;
    return (idb ? Promise.resolve() : idbOpen()).then(function () { return idbPut('book:' + id, u8); }).then(function (ok) {
      var b = bookOf(id); if (b) b.noStore = !ok;
      if (!ok) toast('Máy KHÔNG lưu được file sổ điểm vào bộ nhớ của trình duyệt (có thể đã hết chỗ). Điểm vừa ghi chỉ còn đến khi đóng trang: hãy tải file về ngay ở thẻ Thiết lập, bước 1.', 15000);
      return ok;
    });
  }
  function bookOf(id) { return (state.books || []).filter(function (b) { return b.id === id; })[0] || null; }
  function bookClass(c) { var b = bookOf(c.bookId); return b ? b.classes.filter(function (k) { return k.lop === c.lop; })[0] || null : null; }
  function onClassFiles(files) {
    var list = Array.prototype.slice.call(files), added = [], plain = null, sure = false;
    var step = function (i) {
      if (i >= list.length) return finish();
      return readFile(list[i]).then(function (u8) {
        var bk = null; try { bk = XlsTool.readBook(u8); } catch (e) { bk = null; }
        if (bk) added.push({ name: list[i].name, u8: u8, classes: bk.classes, fmt: bk.fmt || '' }); else if (!plain) plain = list[i];
      }, function () {}).then(function () { return step(i + 1); });
    };
    var finish = function () {
      if (!added.length) { if (plain) onClassFile(plain); return; }
      if (!state.books) state.books = [];
      var filled = function (cl) { var n = 0; cl.forEach(function (k) { k.parts.forEach(function (pt) { pt.cols.forEach(function (o) { n += o.filled; }); }); }); return n; };
      var lose = added.filter(function (a) { var old = state.books.filter(function (b) { return b.fileName === a.name; })[0]; return old && filled(old.classes) > filled(a.classes); });
      if (lose.length && !sure) {
        ask('App đang giữ file ' + lose.map(function (a) { return a.name; }).join(', ') + ' có nhiều điểm hơn file vừa chọn. Thay bằng file vừa chọn thì điểm đã ghi trong app sẽ mất. Vẫn thay?', 'Thay file').then(function (y) {
          if (y) { sure = true; finish(); } else { added = added.filter(function (a) { return lose.indexOf(a) < 0; }); sure = true; if (added.length) finish(); }
        });
        return;
      }
      added.forEach(function (a) {
        var old = state.books.filter(function (b) { return b.fileName === a.name; })[0], id = old ? old.id : Date.now().toString(36) + (++seq);
        if (old) { old.classes = a.classes; old.fmt = a.fmt; old.dirty = false; inBook = { id: '', sc: null }; } else state.books.push({ id: id, fileName: a.name, classes: a.classes, fmt: a.fmt });
        bookPut(id, a.u8);
      });
      if (isBook()) { if (bookClass(state.cls)) refreshBookClass(); setTimeout(repend, 0); }      // lớp đang mở: cập nhật cột, và số báo danh lấy từ sổ điểm chung vừa nạp (với sổ vnEdu)
      state.books.sort(function (x, y) { return (x.fmt === 'vnedu') - (y.fmt === 'vnedu') || x.classes[0].lop.localeCompare(y.classes[0].lop, 'vi', { numeric: true }); });
      persist(); renderAll();
      var n = 0; state.books.forEach(function (b) { n += b.classes.length; });
      var vn = added.filter(function (a) { return a.fmt === 'vnedu'; }).length;
      toast('Đã nạp ' + added.length + ' file sổ điểm' + (vn ? ' (' + vn + ' file vnEdu nhiều lớp)' : '') + '. App đang có ' + n + ' lớp, xếp theo khối: chọn khối rồi chọn lớp ở bước 1.' + (plain ? ' File còn lại không phải sổ điểm nhiều lớp nên chưa nạp.' : ''), 7000);
    };
    step(0);
  }
  function nameKey(s) { return String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim(); }
  /* Học sinh của một lớp trong sổ, kèm số báo danh. Sổ vnEdu không có cột số báo danh: lấy từ sổ điểm chung đã nạp của đúng lớp đó, khớp theo họ tên
     (chỉ khi tên đó là duy nhất ở cả hai danh sách). Trả về { list, src (có sổ điểm chung của lớp này), n (số em lấy được số báo danh) }. */
  function kStudents(k, pi) {
    var list = k.parts[pi || 0].students.map(function (st) { return { r: st.r, stt: st.stt, sbd: st.sbd, name: st.name }; }), out = { list: list, src: false, n: 0, need: 0 };
    if (list.some(function (s) { return !!s.sbd; })) return out;
    out.need = list.length;
    var srcK = null; (state.books || []).forEach(function (b) { if (b.fmt === 'vnedu') return; b.classes.forEach(function (o) { if (o !== k && o.lop.toUpperCase() === k.lop.toUpperCase() && o.parts[0].students.some(function (s) { return !!s.sbd; })) srcK = o; }); });
    if (!srcK) return out;
    out.src = true;
    var map = {}, dup = {}, seen = {};
    srcK.parts[0].students.forEach(function (s) { var q = nameKey(s.name); if (q in map) dup[q] = 1; map[q] = s.sbd; });
    list.forEach(function (s) { var q = nameKey(s.name); seen[q] = (seen[q] || 0) + 1; });
    list.forEach(function (s) { var q = nameKey(s.name); if (map[q] && !dup[q] && seen[q] === 1) { s.sbd = map[q]; out.n++; } });
    return out;
  }
  function refreshBookClass() {           // cập nhật danh sách cột (số ô đã có điểm) và học sinh của lớp đang mở từ dữ liệu sổ điểm
    var k = bookClass(state.cls); if (!k) return;
    var cols = [];
    // kmon: tên dùng để lưu đáp án. Cột cuối kỳ (CK1) của sổ vnEdu dùng chung đáp án với cột môn đó trong sổ điểm chung; các cột khác có đáp án riêng.
    k.parts.forEach(function (pt, pi) { pt.cols.forEach(function (o) { if (o.kind === 'tn' || o.kind === 'mot') cols.push({ id: pi + ':' + o.c, p: pi, c: o.c, label: o.name, group: o.group, kind: o.kind, tl: o.tl, filled: o.filled, hidden: false, kmon: o.short ? (/^ck/i.test(o.short) ? o.mon : o.name) : '' }); }); });
    state.cls.columns = cols;
    var cc = colOf(), pi = cc ? cc.p : 0, ks = kStudents(k, pi);
    state.cls.students = ks.list; state.cls.sbdInfo = ks.need ? { src: ks.src, n: ks.n, total: ks.need } : null;
  }
  // keep: mã các phiếu chờ xem lại cần giữ (phiếu mang số báo danh của lớp sắp mở)
  function wipeWork(keep) {
    keep = keep || [];
    state.col = null; state.tlImp = null; state.results = {}; state.wrote = {}; inBook = { id: '', sc: null };
    state.pend = (state.pend || []).filter(function (p) { return keep.indexOf(p.id) >= 0; });
    var np = {}; state.pend.forEach(function (p) { if (pimg[p.id]) np[p.id] = pimg[p.id]; }); pimg = np;
    fails = []; imgs = {}; lastSaved = []; idbClearImgs(state.pend.map(function (p) { return 'p' + p.id; }));
  }
  function pendFor(students) {          // các phiếu chờ có số báo danh thuộc danh sách học sinh này
    var sb = {}; (students || []).forEach(function (st) { if (st.sbd) sb[String(st.sbd)] = 1; });
    return (state.pend || []).filter(function (p) { return p.res.sbd && sb[p.res.sbd]; }).map(function (p) { return p.id; });
  }
  // Sau khi đổi lớp hoặc đổi đáp án: dò lại học sinh cho các phiếu chờ theo số báo danh của lớp đang mở, phiếu nào đã rõ ràng thì lưu luôn.
  function repend() {
    if (!state.cls || !state.pend || !state.pend.length) return;
    var changed = false;
    state.pend.slice().forEach(function (p) {
      var r = p.res;
      if (hasSbd() && /^\d+$/.test(r.sbd || '')) { var hit = bySbd(r.sbd); if (hit && r.stt !== hit.stt) { r.stt = hit.stt; r.sbdNear = false; delete r.who; changed = true; } }
      if (r.stt !== null && !student(r.stt)) { r.stt = null; changed = true; }
      if (!ready() || r.stt === null) return;
      var rest = state.pend; state.pend = rest.filter(function (x) { return x !== p; }); var ok = isClean(r); state.pend = rest;
      if (ok) pendUrl(p.id).then(function (u) { if (state.pend.indexOf(p) < 0 || state.results[r.stt]) return; dropPend(p.id); commit(r, u); });
    });
    if (changed) { persist(); renderScan(); }
  }
  // Tên khối của một file sổ điểm chung: lấy theo số đứng đầu tên lớp (8A → Khối 8)
  function gradeOf(lop) { var m = /^\s*(\d{1,2})/.exec(lop || ''); return m ? m[1] : ''; }
  function bookGrades(bk) { var o = []; ((bk && bk.classes) || []).forEach(function (k) { var g = gradeOf(k.lop); if (g && o.indexOf(g) < 0) o.push(g); }); return o.sort(function (a, b) { return a - b; }); }
  function bookTitle(bk) {
    var g = bookGrades(bk);
    if (bk && bk.fmt === 'vnedu') return 'Sổ vnEdu' + (g.length ? ' khối ' + g.join(', ') : '');
    return g.length ? 'Khối ' + g.join(', ') : String((bk && bk.fileName) || 'Sổ điểm').replace(/\.[^.]+$/, '');
  }
  function gradable(k) { return k.parts.some(function (pt) { return pt.cols.some(function (o) { return o.kind === 'tn' || o.kind === 'mot'; }); }); }
  /* Các nhóm "khối" để chọn lớp: mỗi khối của mỗi file sổ điểm là một nhóm (file vnEdu nhiều lớp được tách riêng từng khối).
     item(bk, k) trả về dòng của một lớp. Nhóm trùng tên khối (sổ điểm chung và sổ vnEdu cùng khối) thì kèm nhãn nguồn. */
  function khoiGroups(item) {
    var out = [], cnt = {};
    (state.books || []).forEach(function (bk, bi) {
      var gs = bookGrades(bk); if (!gs.length) gs = [''];
      gs.forEach(function (g) {
        var ks = bk.classes.filter(function (k) { return (gradeOf(k.lop) || '') === g && gradable(k); }); if (!ks.length) return;
        var subs = []; ks.forEach(function (k) { k.parts.forEach(function (pt) { pt.cols.forEach(function (o) { if ((o.kind === 'tn' || o.kind === 'mot') && subs.indexOf(o.name) < 0) subs.push(o.name); }); }); });
        out.push({ id: bk.id + '|' + g, bookId: bk.id, g: g, bi: bi + (bk.fmt === 'vnedu' ? 1000 : 0), title: g ? 'Khối ' + g : bookTitle(bk), tag: bk.fmt === 'vnedu' ? 'vnEdu' : 'sổ chung', subs: subs, list: ks.map(function (k) { return item(bk, k); }) });
      });
    });
    out.sort(function (a, b) { return (a.g || 99) - (b.g || 99) || a.bi - b.bi; });
    out.forEach(function (o) { cnt[o.title] = (cnt[o.title] || 0) + 1; }); out.forEach(function (o) { if (cnt[o.title] < 2) o.tag = ''; delete o.bi; });
    return out;
  }
  // Danh sách khối, rồi các lớp của khối đang chọn. groups: [{ id, title, list: [{ lop, sub, on, dis }] }]
  var uiKhoi = null, clsKhoi = null;
  function khoiList(box, groups, sel, onKhoi, onCls) {
    if (sameSig(box, JSON.stringify([sel, groups]))) return;
    box.textContent = '';
    var cur = groups.filter(function (g) { return g.id === sel; })[0] || groups.filter(function (g) { return g.list.some(function (k) { return k.on; }); })[0] || groups[0];
    var top = el('div', { className: 'chips khoi', role: 'radiogroup', 'aria-label': 'Chọn khối' }); box.appendChild(top);
    groups.forEach(function (g) {
      top.appendChild(el('button', { className: 'chip', type: 'button', role: 'radio', 'aria-checked': String(g === cur), on: { click: function () { onKhoi(g.id); } } }, [el('b', { text: g.title }), el('small', { text: (g.tag ? g.tag + ' · ' : '') + g.list.length + ' lớp' })]));
    });
    var row = el('div', { className: 'chips', role: 'group', 'aria-label': 'Các lớp của ' + cur.title }); box.appendChild(row);
    cur.list.forEach(function (k) {
      row.appendChild(el('button', { className: 'chip', type: 'button', role: 'radio', 'aria-checked': String(!!k.on), disabled: !!k.dis, on: { click: function () { onCls(cur.id, k.lop); } } }, [el('b', { text: k.lop }), el('small', { text: k.sub })]));
    });
  }
  /* Đáp án lưu theo khối (file sổ điểm) và môn: state.keys[mã] = đáp án; state.keyFor = mã của đáp án đang dùng.
     Đổi sang khối hoặc môn khác: có đáp án đã lưu thì tự dùng; chưa có thì bỏ đáp án đang dùng (nó là của khối khác) để thầy cô nạp. */
  function keyId(bookId, label) { return bookId + '|' + label; }
  function keyBase() { var c = state.cls; return !c || c.remote ? '' : (c.kind === 'chung' ? 'k:' + (gradeOf(c.lop) ? 'Khối ' + gradeOf(c.lop) : bookTitle(bookOf(c.bookId))) : ''); }      // sổ vnEdu từng lớp: đáp án giữ nguyên khi đổi file, không lưu riêng
  function keyNow() { var c = colOf(), b = keyBase(); return b && c ? keyId(b, c.kmon || c.label) : ''; }
  function rememberKey() {
    var id = keyNow(); if (!id || !state.key) return;
    state.key.pts = JSON.parse(JSON.stringify(state.pts));          // thang điểm đi kèm đáp án: đổi khối thì thang điểm đổi theo
    if (!state.keys) state.keys = {}; state.keys[id] = state.key; state.keyFor = id;
  }
  function useSavedKey() {              // gọi sau khi đổi lớp hoặc môn
    var id = keyNow(); if (!id) return;
    if (state.keys && state.keys[id]) {
      var same = state.keyFor === id && !!state.key; state.key = state.keys[id]; state.keyFor = id;
      if (!same && state.key.pts) state.pts = JSON.parse(JSON.stringify(state.key.pts));
      return same ? '' : 'used';
    }
    if (state.keyFor && state.keyFor !== id) { state.key = null; state.keyFor = null; return 'none'; }
    return '';
  }
  function keyTitle(id) { var i = id.lastIndexOf('|'); return id.slice(2, i) + ' · ' + id.slice(i + 1); }
  function renderKeys() {
    var box = $('keyList'); if (!box) return;
    var ids = Object.keys(state.keys || {}).sort(function (x, y) { return keyTitle(x).localeCompare(keyTitle(y), 'vi', { numeric: true }); });
    box.hidden = $('keyListH').hidden = !ids.length || !!state.remote; if (box.hidden) { box.textContent = ''; box._sig = ''; return; }
    if (sameSig(box, JSON.stringify(ids.map(function (id) { var k = state.keys[id]; return [id, state.keyFor === id && !!state.key, k.codes.length, k.codes[0], k.at || 0, k.fileName || '', k.okFor || '']; })))) return;
    box.textContent = '';
    ids.forEach(function (id) {
      var k = state.keys[id], on = state.keyFor === id && !!state.key;
      box.appendChild(el('div', { className: 'archrow' }, [
        el('div', { className: 'nm' }, [el('b', { text: keyTitle(id) + (on ? ' (đang dùng)' : '') }), (function () { var g = (/^k:Khối (\d+)\|/.exec(id) || [])[1], h = keyGrade(k); return g && h && g !== h && k.okFor !== 'g' + g ? el('span', { className: 'pill bad', text: 'có vẻ là đáp án khối ' + h + ', nên xoá rồi nạp lại' }) : null; })(), el('small', { text: k.codes.length + ' mã đề: ' + k.codes[0] + (k.codes.length > 1 ? '…' + k.codes[k.codes.length - 1] : '') + (k.at ? ' · nạp ngày ' + dayVN(k.at) : '') + (k.fileName ? ' · ' + k.fileName : '') })]),
        el('button', { className: 'btn danger', type: 'button', text: 'Xoá', 'aria-label': 'Xoá đáp án ' + keyTitle(id), on: { click: function () {
          ask('Xoá đáp án đã lưu của ' + keyTitle(id) + '?' + (on && localCount() ? ' Đáp án này đang dùng để chấm ' + localCount() + ' bài: hãy lưu điểm trước.' : ''), 'Xoá đáp án').then(function (y) {
            if (!y) return; delete state.keys[id]; if (state.keyFor === id) { state.keyFor = null; state.key = null; } persist(); renderAll();
          });
        } } })]));
    });
  }
  // keepLabel: tên môn đang chấm, để lớp mới chọn sẵn đúng môn đó; sameBook: cùng một file (cùng khối) thì đáp án đang nạp vẫn dùng được;
  // quiet: máy chụp (điện thoại) yêu cầu đổi lớp, không đổi thẻ hay hiện thông báo trên máy này
  // stay: đổi lớp ngay ở thẻ Thiết lập (giữ môn đang chọn, đáp án đổi theo khối), không tự nhảy sang thẻ Chấm bài
  function openClass(bookId, lop, keepLabel, sameBook, quiet, stay) {
    var b = bookOf(bookId); if (!b) return;
    var kc = b.classes.filter(function (k) { return k.lop === lop; })[0];
    var prev = isBook() && state.cls.bookId !== bookId ? bookOf(state.cls.bookId) : null;
    var c00 = colOf(), keepK = c00 && c00.label === keepLabel ? (c00.kmon || c00.label) : (state.lastKmon && state.lastLabel === keepLabel ? state.lastKmon : keepLabel), key0 = keyNow();
    var warnPrev = function () { if (prev && prev.dirty && !quiet) toastAdd('File ' + bookTitle(prev) + ' có điểm chưa tải về máy: tải ở thẻ Thiết lập, bước 1.', 10000); };
    rememberKey();
    state.cls = { kind: 'chung', bookId: bookId, fileName: b.fileName, b64: null, lop: lop, isXls: false, columns: [], students: [] };
    wipeWork(kc ? pendFor(kStudents(kc, 0).list) : []); refreshBookClass();
    // giữ môn: đúng tên cột; không có thì cột cùng môn (ví dụ "Tin học" của sổ điểm chung ứng với "Tin học · CK1" của sổ vnEdu)
    var col = keepLabel ? (state.cls.columns.filter(function (c) { return c.label === keepLabel; })[0] || state.cls.columns.filter(function (c) { return (c.kmon || c.label) === keepK; })[0]) : null;
    if (col) { state.col = colKey(col); state.lastLabel = col.label; state.lastKmon = col.kmon || col.label; refreshBookClass(); }
    sameBook = !!col && !!key0 && key0 === keyNow();      // từ đây: "cùng khối, cùng môn" tức là cùng một đáp án (một file vnEdu có thể chứa nhiều khối)
    if (col) { if (!sameBook && !state.keyFor && state.key) state.keyFor = 'khối trước'; useSavedKey(); }      // khối khác: dùng đáp án đã lưu của khối đó, chưa có thì phải nạp
    else if (prev && state.keyFor && state.keys && state.keys[state.keyFor]) { state.key = null; state.keyFor = null; }      // sang khối khác mà lớp mới không có môn đang chọn: không để đáp án của khối trước hiện như đang dùng (nó vẫn được lưu theo khối của nó)
    persist(); renderAll(); repend();
    if (!col || quiet) return warnPrev();
    if (stay) {
      toastAdd('Lớp ' + lop + ' · ' + col.label + ': ' + (state.key ? (sameBook ? 'đáp án giữ nguyên.' : 'dùng đáp án đã lưu của ' + keyTitle(keyNow()) + (state.key.fileName ? ' (file ' + state.key.fileName + ').' : '.')) : keyTitle(keyNow()) + ' chưa có đáp án đã lưu, thầy cô nạp đáp án ở bước 3.'), 7000);
      return warnPrev();
    }
    if (state.key) { setTab('scan'); toast('Đang chấm lớp ' + lop + ' · ' + col.label + (sameBook ? '. Đáp án giữ nguyên.' : '. Dùng lại đáp án đã nạp cho khối này.'), 5000); }
    else { setTab('setup'); toast('Đã chuyển sang lớp ' + lop + ' · ' + col.label + '. Khối này chưa có đáp án đã lưu: thầy cô nạp đáp án ở bước 3 rồi bấm Bắt đầu chấm.', 8000); try { $('st3').scrollIntoView({ block: 'start' }); } catch (e) {} }
    warnPrev();
  }
  function pickClass(bookId, lop, keep, stay, label) {
    if (isBook() && state.cls.bookId === bookId && state.cls.lop === lop) return;
    var c0 = colOf(), keepLabel = keep ? (label || (isBook() && c0 ? c0.label : (stay && state.lastLabel) || null)) : null, sameBook = isBook() && state.cls.bookId === bookId;
    var n = localCount() + (state.pend ? state.pend.length : 0);
    var pc = pendingClears(), pcTxt = pc ? ' Điểm đã ghi trong sổ của ' + pc + ' em không còn bài sẽ được xoá khỏi sổ.' : '';
    if (!localCount() && !(state.pend || []).length && !pc) return openClass(bookId, lop, keepLabel, sameBook, false, stay);
    var bk0 = bookOf(bookId), kc0 = bk0 && bk0.classes.filter(function (k) { return k.lop === lop; })[0], kp = kc0 ? pendFor(kStudents(kc0, 0).list).length : 0, drop = state.pend.length - kp;
    var cur0 = state.cls, keepSc = isBook() && colOf() && (localCount() || pc), pd = pcTxt + (kp ? ' ' + kp + ' phiếu chờ mang số báo danh lớp ' + lop + ' sẽ được chấm theo lớp ' + lop + '.' : '') + (drop ? ' ' + drop + ' phiếu chờ xem lại khác sẽ bị bỏ.' : ''), msg = keepSc
      ? 'Đổi sang lớp ' + lop + '? Điểm lớp ' + cur0.lop + ' (' + localCount() + ' bài) sẽ được ghi vào file sổ điểm giữ trong app, ảnh các bài được cất vào mục "Ảnh đã lưu trong app" ở thẻ Bảng điểm.' + pd
      : 'Đổi sang lớp ' + lop + ' sẽ xoá kết quả đang chấm' + (cur0 && cur0.lop ? ' của lớp ' + cur0.lop : '') + ' (ảnh các bài vẫn được cất trong app). Thầy cô đã lưu file điểm chưa?' + pd;
    ask(msg, 'Đổi lớp').then(function (y) {
      if (!y) return;
      var go = function () { leaveWork(function () { openClass(bookId, lop, keepLabel, sameBook, false, stay); }); };
      if (keepSc) bookWrite().then(go, function (e) { toast((e && e.message) || 'Chưa ghi được điểm vào file, nên chưa đổi lớp.', 6000); });
      else go();
    });
  }
  // Bảng chọn lớp để chấm tiếp (mở từ thẻ Chấm bài, Bảng điểm). Trên máy chụp đang ghép: danh sách lớp do máy tính gửi sang, chọn lớp là nhờ máy tính đổi.
  var clsMon = null;                    // môn đang chọn trong bảng chuyển lớp
  function clsOpen() { clsKhoi = null; clsMon = null; clsRender(true); }
  function clsRender(first) {
    var rm = state.remote, box = $('clsList'), c = state.cls, col = colOf(), groups = [];
    var lopNow = rm ? rm.lop : (c && c.kind === 'chung' ? c.lop : ''), monNow = rm ? rm.col : (col ? col.label : '');
    if (rm) { var seen = {}; (rm.classes || []).forEach(function (k) { var gid = k.b + '|' + gradeOf(k.lop); if (!seen[gid]) { seen[gid] = { id: gid, title: k.g || 'Khối', tag: k.t || '', subs: (rm.subjects && rm.subjects[gid]) || [], list: [] }; groups.push(seen[gid]); } seen[gid].list.push({ lop: k.lop, n: k.n, done: k.done, on: k.b === rm.book && k.lop === rm.lop }); }); }
    else groups = khoiGroups(function (bk, k) {
      var done = 0, on = !!(c && c.kind === 'chung' && c.bookId === bk.id && c.lop === k.lop);
      if (col && c && c.kind === 'chung') k.parts.forEach(function (pt) { pt.cols.forEach(function (o) { if ((o.kind === 'tn' || o.kind === 'mot') && o.name === col.label) done = o.filled; }); });
      return { lop: k.lop, n: k.parts[0].students.length, done: done, on: on };
    });
    if (!groups.length) {
      if (rm) return toast('Máy tính chưa gửi danh sách lớp. Máy tính cần nạp file "Sổ điểm chung" (nhiều lớp) thì điện thoại mới chuyển lớp được.', 7000);
      goHome(); return toast('Chọn file sổ điểm của lớp tiếp theo ở bước 1.', 5000);
    }
    // khối đang xem, và môn đang chọn (mặc định là môn đang chấm)
    var cur = groups.filter(function (g) { return g.id === clsKhoi; })[0] || groups.filter(function (g) { return g.list.some(function (k) { return k.on; }); })[0] || groups[0];
    var subs = cur.subs.length ? cur.subs : (monNow ? [monNow] : []), mon = subs.indexOf(clsMon) >= 0 ? clsMon : (subs.indexOf(monNow) >= 0 ? monNow : (subs[0] || ''));
    var mb = $('clsMon');
    if (mb) {
      mb.hidden = $('clsMonH').hidden = subs.length < 2;
      if (!sameSig(mb, JSON.stringify([subs, mon]))) {
        mb.textContent = '';
        subs.forEach(function (name) { mb.appendChild(el('button', { className: 'chip', type: 'button', role: 'radio', 'aria-checked': String(name === mon), on: { click: function () { clsMon = name; clsRender(false); } } }, [el('b', { text: name })])); });
      }
    }
    var other = !!mon && mon !== monNow;      // đang chọn môn khác môn đang chấm: bấm cả vào lớp đang chấm cũng được (đổi môn)
    groups.forEach(function (g) { g.list = g.list.map(function (k) { return { lop: k.lop, sub: k.on ? (other ? 'đổi môn' : 'đang chấm') : (!other && k.done ? k.done + ' điểm' : k.n + ' HS'), on: k.on, dis: k.on && !other }; }); });
    khoiList(box, groups.map(function (g) { return { id: g.id, title: g.title, tag: g.tag, list: g.list }; }), cur.id, function (id) { clsKhoi = id; clsRender(false); }, function (gid, lop) {
      $('clsPanel').hidden = true; var id = gid.split('|')[0];
      if (rm) return remotePick(id, lop, mon);
      if (isBook() && c.bookId === id && c.lop === lop) {        // cùng lớp, đổi môn
        var nc = c.columns.filter(function (x) { return x.label === mon; })[0];
        if (nc) pickCol(nc, function () { if (!state.key) setTab('setup'); }); else toast('Lớp ' + lop + ' không có cột điểm môn ' + mon + '.', 6000);
      } else pickClass(id, lop, true, false, mon);
    });
    $('clsNote').textContent = (lopNow && monNow ? 'Đang chấm lớp ' + lopNow + ' · ' + monNow + '. ' : '') + (subs.length > 1 ? 'Chọn môn, chọn khối, rồi bấm vào lớp cần chấm' + (other ? ' (đổi môn cho lớp đang chấm thì bấm vào chính lớp đó)' : '') + '. ' : 'Chọn khối, rồi chọn lớp chấm tiếp. ') + (rm ? 'Máy tính' : 'App') + ' ghi điểm lớp đang chấm vào file, cất ảnh, rồi mở lớp và môn mới. Đáp án lấy theo khối và môn đã lưu; chưa có thì app báo nạp.';
    $('clsHome').hidden = !!rm; $('clsPanel').hidden = false;
  }
  function remotePick(b, lop, mon) {    // máy chụp: nhờ máy tính đổi lớp (và môn, nếu chọn môn khác)
    var unsent = Object.keys(state.results).filter(function (k) { return !state.results[k].sent; }).length, r = state.remote;
    if (link.status !== 'on') return toast('Đang mất kết nối với máy tính. Chờ nối lại rồi chuyển lớp.', 5000);
    if (unsent) return toast('Còn ' + unsent + ' bài chưa gửi về máy tính. Chờ gửi xong rồi chuyển lớp.', 5000);
    var kp = 0; (state.pend || []).forEach(function (p) { if (sbdOtherClass(p.res.sbd) === lop) kp++; });
    var drop = (state.pend || []).length - kp;
    var monTxt = mon && mon !== r.col ? ' · môn ' + mon : '';
    ask('Chuyển sang lớp ' + lop + monTxt + '? Máy tính sẽ ghi điểm lớp ' + (r.lop || 'đang chấm') + (r.col ? ' · ' + r.col : '') + ' vào file sổ điểm và cất ảnh các bài.' + (kp ? ' ' + kp + ' phiếu chờ mang số báo danh lớp ' + lop + ' sẽ được chấm theo lớp ' + lop + '.' : '') + (drop ? ' ' + drop + ' phiếu chờ xem lại khác sẽ bị bỏ.' : ''), 'Chuyển lớp')
      .then(function (y) { if (!y) return; linkSend({ t: 'switch', b: b, lop: lop, mon: mon || '' }); toast('Đang nhờ máy tính chuyển sang lớp ' + lop + monTxt + '…', 8000); });
  }
  // Gợi ý khi các phiếu chờ xem lại mang số báo danh của một lớp khác (chụp nhầm lớp, hoặc chưa đổi lớp)
  function otherClsHint() {
    var box = $('otherCls'); if (!box) return;
    var tally = {}, top = '', n = 0;
    (state.pend || []).forEach(function (p) { if (p.res.stt !== null) return; var o = sbdOtherClass(p.res.sbd); if (o) { tally[o] = (tally[o] || 0) + 1; if (tally[o] > n) { n = tally[o]; top = o; } } });
    box.hidden = !top; if (!top) return;
    $('otherClsTxt').textContent = n + ' phiếu chờ xem lại mang số báo danh của lớp ' + top + ', không phải lớp đang chấm.';
    $('btnOtherCls').textContent = 'Chuyển sang lớp ' + top + ' và chấm các phiếu này';
    $('btnOtherCls').onclick = function () {
      if (state.remote) { var k = (state.remote.classes || []).filter(function (x) { return x.lop === top; })[0]; if (k) remotePick(k.b, top); else toast('Máy tính chưa gửi danh sách lớp.'); return; }
      var hit = null; (state.books || []).forEach(function (bk) { bk.classes.forEach(function (k) { if (k.lop === top) hit = bk.id; }); });
      if (hit) pickClass(hit, top, true);
    };
  }
  function pendClear() {
    var n = (state.pend || []).length + fails.length; if (!n) return;
    ask('Xoá tất cả ' + n + ' phiếu đang chờ xem lại? Các bài đã chấm vẫn giữ.', 'Xoá tất cả').then(function (y) {
      if (!y) return;
      (state.pend || []).forEach(function (p) { idbDo('readwrite', function (st) { st.delete('p' + p.id); }); });
      fails.forEach(function (f) { try { URL.revokeObjectURL(f.url); } catch (e) {} });
      state.pend = []; pimg = {}; fails = []; $('scanErr').hidden = true; persist(); renderAll();
    });
  }
  function goHome() { $('clsPanel').hidden = true; setTab('setup'); $('main').scrollTop = 0; }
  function pickCol(col, then) {
    var go = function () { go1(); if (then) then(); };
    var go1 = function () {
      rememberKey(); state.col = colKey(col); if (isBook()) { state.lastLabel = col.label; state.lastKmon = col.kmon || col.label; refreshBookClass(); }
      var r = useSavedKey(), id = keyNow(); rememberKey(); persist(); renderAll(); repend();
      if (r === 'used') toastAdd('Dùng đáp án đã lưu của ' + keyTitle(id) + '.', 6000);
      else if (r === 'none') toastAdd(keyTitle(id) + ' chưa có đáp án đã lưu: thầy cô nạp file đáp án ở bước 3.', 8000);
    };
    var cc = colOf(), n = localCount();
    var pc = pendingClears(), pcTxt = pc ? ' Điểm đã ghi trong sổ của ' + pc + ' em không còn bài sẽ được xoá khỏi sổ.' : '';
    if (!(isBook() && cc && state.col !== colKey(col) && (n || state.pend.length || pc))) return go();
    ask('Đổi sang môn ' + col.label + '? ' + (n ? 'Điểm môn ' + cc.label + ' (' + n + ' bài) sẽ được ghi vào file sổ điểm giữ trong app, ảnh các bài được cất vào mục "Ảnh đã lưu trong app" ở thẻ Bảng điểm.' : '') + (state.pend.length ? ' ' + state.pend.length + ' phiếu chờ xem lại sẽ bị bỏ.' : '') + pcTxt, 'Đổi môn').then(function (y) {
      if (!y) return;
      var next = function () { leaveWork(function () { wipeWork(); go(); }); };
      if (n || pc) bookWrite().then(next, function (e) { toast((e && e.message) || 'Chưa ghi được điểm vào file, nên chưa đổi môn.', 6000); });
      else next();
    });
  }
  // Các ô cần ghi vào sổ điểm chung cho lớp và môn đang chấm: điểm trắc nghiệm vào cột TN, điểm tự luận vào cột TL (môn chỉ có một cột thì ghi tổng).
  /* state.wrote[stt] = { tn: 1, tl: 1 }: các ô app đã ghi vào sổ điểm chung cho lớp và môn đang mở (trong lượt chấm này).
     Bài bị xoá hoặc chuyển sang em khác sau khi đã ghi: ô đã ghi cho em cũ được xoá trắng ở lần ghi kế tiếp, không để điểm ghi nhầm nằm lại trong file. */
  function bookEdits() {
    var col = colOf(), k = bookClass(state.cls), pt = k.parts[col.p], out = [], w = state.wrote || {};
    pt.students.forEach(function (st) {
      var r = state.results[st.stt], g = r ? grade(r) : null, ti = state.tlImp && state.tlImp.map[st.stt], was = w[st.stt] || {};
      var tl = r && r.tl !== null && r.tl !== undefined ? r.tl : (ti ? ti.v : null);
      if (col.tl !== null) {
        if (g) out.push({ path: pt.path, sheet: pt.si, r: st.r, c: col.c, v: round2(g.tn), stt: st.stt, k: 'tn' });
        else if (was.tn) out.push({ path: pt.path, sheet: pt.si, r: st.r, c: col.c, v: null, stt: st.stt, k: 'tn' });
        if (tl !== null) out.push({ path: pt.path, sheet: pt.si, r: st.r, c: col.tl, v: tl, stt: st.stt, k: 'tl' });
        else if (was.tl) out.push({ path: pt.path, sheet: pt.si, r: st.r, c: col.tl, v: null, stt: st.stt, k: 'tl' });
      } else if (g) out.push({ path: pt.path, sheet: pt.si, r: st.r, c: col.c, v: total(r), stt: st.stt, k: 'tn' });
      else if (was.tn) out.push({ path: pt.path, sheet: pt.si, r: st.r, c: col.c, v: null, stt: st.stt, k: 'tn' });
    });
    return out;
  }
  function pendingClears() {             // số em có ô điểm app đã ghi nhưng bài không còn
    var w = state.wrote || {}; return isBook() && colOf() ? Object.keys(w).filter(function (k) { return !state.results[k]; }).length : 0;
  }
  // Điểm đang có trong file sổ điểm cho lớp và môn đang mở (để hiện ở Bảng điểm với những em chưa chấm lần này)
  var inBook = { id: '', sc: null };
  function inBookId() { var c = colOf(); return isBook() && c ? state.cls.bookId + '|' + state.cls.lop + '|' + c.id : ''; }
  function splitScores(fresh) { var m = {}; fresh.classes.forEach(function (k) { k.parts.forEach(function (pt, pi) { m[k.lop + '|' + pi] = pt.sc || {}; delete pt.sc; }); }); return m; }
  function takeScores(m) { var c = colOf(); if (!isBook() || !c) return; inBook = { id: inBookId(), sc: m[state.cls.lop + '|' + c.p] || {} }; }
  function loadInBook() {
    var id = inBookId(); if (!id || inBook.id === id) return; inBook = { id: id, sc: null };
    bookGet(state.cls.bookId).then(function (u8) {
      if (!u8 || inBookId() !== id) return; var fresh = XlsTool.readBook(u8, true); if (!fresh) return;
      takeScores(splitScores(fresh)); renderTable();
    }, function () {});
  }
  function bookClearCell(s) {             // xoá một ô điểm trắc nghiệm đang có trong sổ (điểm ghi nhầm từ lượt chấm trước)
    var col = colOf(), k = bookClass(state.cls), pt = k.parts[col.p], st = pt.students.filter(function (x) { return x.stt === s.stt; })[0], id = state.cls.bookId; if (!st) return;
    bookGet(id).then(function (u8) {
      if (!u8) throw new Error('App không còn giữ file ' + state.cls.fileName + '.');
      var out = XlsTool.patchBook(u8, [{ path: pt.path, sheet: pt.si, r: st.r, c: col.c, v: null }]), fresh = XlsTool.readBook(out, true), b = bookOf(id);
      if (!fresh) throw new Error('File sau khi sửa không đọc lại được.');
      var m = splitScores(fresh), got = ((m[state.cls.lop + '|' + col.p] || {})[st.stt] || {})[col.c];
      if (got !== undefined && got !== null && got !== '') throw new Error('Đọc lại file thấy ô vẫn còn điểm.');
      return bookPut(id, out).then(function () {
        if (b) { b.classes = fresh.classes; b.dirty = true; } refreshBookClass(); takeScores(m); persist(); renderAll(); toast('Đã xoá điểm của em ' + s.name + ' khỏi sổ điểm giữ trong app.', 5000);
      });
    }).catch(function (e) { toast('Chưa xoá được: ' + ((e && e.message) || 'lỗi không rõ'), 7000); });
  }
  function bookWrite() {                  // ghi điểm của lớp đang chấm vào file sổ điểm chung giữ trong app; trả về nội dung file mới
    var id = state.cls.bookId, edits = bookEdits(), lopKey = state.cls.lop + '|' + colOf().p;
    return bookGet(id).then(function (u8) {
      if (!u8) throw new Error('App không còn giữ file ' + state.cls.fileName + '. Hãy nạp lại file này rồi lưu.');
      if (!edits.length) return u8;
      var out = XlsTool.patchBook(u8, edits), fresh = XlsTool.readBook(out, true), b = bookOf(id);
      if (!fresh) throw new Error('File sau khi ghi không đọc lại được. File trong app được giữ nguyên.');
      // đọc lại file vừa ghi: từng ô phải đúng điểm vừa ghi thì mới thay file đang giữ
      var m = splitScores(fresh), sc = m[lopKey] || {}, bad = edits.filter(function (e) {
        var got = (sc[e.stt] || {})[e.c]; if (e.v === null) return got !== undefined && got !== null && got !== '';
        return !(Math.abs(Number(String(got).replace(',', '.')) - Math.round(Number(e.v) * 100) / 100) < 1e-6);
      });
      if (bad.length) throw new Error('Đọc lại file thấy ' + bad.length + ' ô chưa đúng điểm vừa ghi (ví dụ em số thứ tự ' + bad[0].stt + '). File trong app được giữ nguyên, chưa ghi.');
      return bookPut(id, out).then(function () {
        var changed = out.length !== u8.length; for (var bi = 0; !changed && bi < out.length; bi++) if (out[bi] !== u8[bi]) changed = true;
        if (b) { b.classes = fresh.classes; if (changed) b.dirty = true; if (isBook() && state.cls.bookId === id) refreshBookClass(); }
        var w = state.wrote || (state.wrote = {});
        edits.forEach(function (e) { var o = w[e.stt] || (w[e.stt] = {}); if (e.v === null) delete o[e.k]; else o[e.k] = 1; if (!o.tn && !o.tl) delete w[e.stt]; });
        takeScores(m); persist(); return out;
      });
    });
  }
  // Tải riêng từng file sổ điểm chung (kể cả khi đang mở lớp của khối khác); b.dirty = có điểm đã ghi mà chưa tải về máy
  function bookDownload(id) {
    var b = bookOf(id); if (!b) return;
    var cur = isBook() && state.cls.bookId === id && colOf() && bookEdits().length;
    (cur ? bookWrite() : bookGet(id)).then(function (u8) {
      if (!u8) throw new Error('App không còn giữ file ' + b.fileName + '. Hãy nạp lại file này.');
      b.dirty = false; persist(); renderAll(); deliver(b.fileName, u8);
    }).catch(function (e) { toast('Chưa tải được file: ' + ((e && e.message) || 'lỗi không rõ'), 7000); });
  }
  function dirtyBooks(exceptId) { return (state.books || []).filter(function (b) { return b.dirty && b.id !== exceptId; }); }
  function booksClear() {
    var dd = dirtyBooks().map(bookTitle);
    ask('Xoá tất cả sổ điểm chung khỏi app trên máy này?' + (dd.length ? ' CHÚ Ý: ' + dd.join(', ') + ' có điểm đã ghi mà CHƯA tải về máy, xoá là mất.' : ' Điểm đã ghi mà chưa tải file về sẽ mất.'), 'Xoá').then(function (y) {
      if (!y) return;
      (state.books || []).forEach(function (b) { delete bookMem[b.id]; idbDo('readwrite', function (st) { st.delete('book:' + b.id); }); });
      state.books = [];
      if (isBook()) { state.cls = null; wipeWork(); }
      persist(); renderAll(); toast('Đã xoá các sổ điểm chung khỏi app.');
    });
  }
  function onClassFile(file) {
    readFile(file).then(function (u8) {
      var gb = XlsTool.readGradebook(u8);
      function apply() {
        state.cls = { fileName: file.name, b64: toB64(u8), lop: gb.lop, isXls: gb.isXls, columns: gb.columns,
          students: gb.students.map(function (s) { return { r: s.r, stt: s.stt, name: s.name }; }) };
        state.col = null; state.tlImp = null; state.results = {}; state.wrote = {}; state.pend = []; pimg = {}; fails = []; imgs = {}; lastSaved = []; idbClearImgs();
        persist(); renderAll();
        if (!gb.isXls) toast('File này không phải .xls 97-2003: khi lưu sẽ mất định dạng. Nên dùng file .xls tải từ vnEdu.', 6000);
      }
      if (localCount()) ask('Nạp sổ điểm mới sẽ xoá kết quả đang chấm' + (state.cls.lop ? ' của lớp ' + state.cls.lop : '') + ' (ảnh các bài vẫn được cất trong app). Thầy cô đã lưu file điểm chưa?', 'Nạp lớp mới').then(function (y) { if (y) leaveWork(apply); });
      else apply();
    }).catch(function (e) { toast(e.message || 'Không đọc được file sổ điểm.', 5000); });
  }
  function onKeyFile(file) {
    readFile(file).then(function (u8) {
      var k = XlsTool.readKey(u8); k.fileName = file.name; k.at = Date.now();
      var use = function () {
        state.key = k; state.keyFor = null; rememberKey(); persist(); renderAll(); repend(); lastSig = ''; lastNeed = ''; pairSync();
        var m = maxTN(), tail = m === null ? '' : ' Trắc nghiệm tối đa ' + fmt(m) + ' điểm theo thang điểm ở bước 4.';
        toast((state.keyFor ? 'Đã lưu đáp án cho ' + keyTitle(state.keyFor) + '. Lần sau đổi sang khối này app tự dùng lại.' : 'Đã nạp đáp án ' + k.codes.length + ' mã đề.') + tail, 6000);
      };
      var n = localCount();
      if (state.key && n) ask('Lớp đang mở đã chấm ' + n + ' bài theo đáp án ' + (state.key.fileName || 'cũ') + '. Đổi sang đáp án ' + file.name + ' thì cả ' + n + ' bài được chấm lại theo đáp án mới. Vẫn đổi?', 'Đổi đáp án').then(function (y) { if (y) use(); });
      else use();
    }).catch(function (e) { toast(e.message || 'Không đọc được file đáp án.', 7000); });
  }
  function onPoints() {
    var a = num($('pt1').value), b = num($('pt2').value), c = num($('pt3').value);
    if (a !== null && a >= 0) state.pts.p1 = a; if (b !== null && b >= 0) state.pts.p2 = b; if (c !== null && c >= 0) state.pts.p3 = c;
    state.pts.p2mode = $('pt2mode').value; rememberKey(); persist(); renderAll();
  }

  /* ---------- đọc ảnh ---------- */
  function decode(file) {
    var opt = { imageOrientation: 'from-image' };
    var viaImg = function () { return new Promise(function (ok, no) { var u = URL.createObjectURL(file), im = new Image(); im.onload = function () { ok(im); URL.revokeObjectURL(u); }; im.onerror = function () { URL.revokeObjectURL(u); no(new Error('Không mở được ảnh.')); }; im.src = u; }); };
    if (window.createImageBitmap) return createImageBitmap(file, opt).catch(viaImg);
    return viaImg();
  }
  function readSheet(file) {
    return decode(file).then(function (im) {
      var out = readImage(im, im.naturalWidth || im.width, im.naturalHeight || im.height);
      if (im.close) im.close();
      return out;
    });
  }
  function readImage(im, w0, h0) {           // im: ảnh đã giải mã hoặc canvas chứa một khung hình camera
    var sc = Math.min(1, 2000 / Math.max(w0, h0));
    var w = Math.round(w0 * sc), h = Math.round(h0 * sc), cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(im, 0, 0, w, h);
    var r = OMR.process(OMR.grayFromRGBA(cx.getImageData(0, 0, w, h).data, w, h), w, h), crop = null;
    if (!r.ok) return r;
    if (aiConf()) { try { crop = nameCrop(im, w0 / w, w0, h0, r); } catch (e) {} }
    // ảnh phiếu đã nắn thẳng, làm phẳng sáng: thu nhỏ còn 1240 px ngang để lưu (đủ rõ để xem lại từng ô tô)
    var rc = document.createElement('canvas'); rc.width = r.rect.w; rc.height = r.rect.h;
    var id = rc.getContext('2d').createImageData(r.rect.w, r.rect.h), d = id.data, g = r.rect.data;
    for (var i = 0, j = 0; i < g.length; i++, j += 4) { d[j] = d[j + 1] = d[j + 2] = g[i]; d[j + 3] = 255; }
    rc.getContext('2d').putImageData(id, 0, 0);
    var oc = document.createElement('canvas'); oc.width = 1240; oc.height = Math.round(1240 * r.rect.h / r.rect.w);
    oc.getContext('2d').drawImage(rc, 0, 0, oc.width, oc.height);
    return { ok: true, read: r, url: oc.toDataURL('image/jpeg', 0.8), crop: crop };
  }
  function buildResult(read) {
    var sbd = read.sbd.text, stt = null, near = false;
    if (hasSbd()) {
      var hit = /^\d+$/.test(sbd) ? bySbd(sbd) : null;
      if (hit) stt = hit.stt;
      else if (sbd && !sbdOtherClass(sbd)) { var nr = nearSbd(sbd); if (nr) { stt = nr.stt; near = true; } }
    } else if (sbd && sbd.indexOf('?') < 0) { var n = parseInt(sbd, 10), s = student(n); if (s) stt = s.stt; }
    return { stt: stt, sbd: sbd, sbdNear: near, made: read.made.text, p1: read.p1.map(function (a) { return a.ans; }),
      p2: read.p2.map(function (rows) { return rows.map(function (a) { return a.ans; }); }), p3: read.p3.map(function (a) { return a.text; }),
      flags: read.flags, tl: null, t: Date.now() };
  }
  function contOn() { return state.cont !== false; }     // chấm liên tục: bài rõ ràng tự lưu, bài cần xem lại để sau
  function isClean(res) {
    if (res.stt === null || state.results[res.stt] || elsewhere(res.stt) || !keyOf(res)) return false;
    if ((state.pend || []).some(function (p) { return p.res.stt === res.stt; })) return false;
    var by = res.who && res.who.by;
    if (by === 'lech' || by === 'lech-nhe' || by === 'ten-chua-chac' || (res.who && res.who.order)) return false;
    if (res.sbdNear) return false;        // số báo danh đọc chưa chắc: để thầy cô xem
    return !relevantFlags(res).some(needLook);
  }
  // Hai lần đọc có phải cùng một tờ phiếu: cùng mã đề, và hoặc cùng số báo danh đọc rõ, hoặc các câu trả lời gần như giống hệt.
  function answersDiff(a, b) {
    var n = 0, i, j;
    for (i = 0; i < 40; i++) if ((a.p1[i] || '') !== (b.p1[i] || '')) n++;
    for (i = 0; i < 8; i++) for (j = 0; j < 4; j++) if (((a.p2[i] || [])[j] || '') !== ((b.p2[i] || [])[j] || '')) n++;
    for (i = 0; i < 6; i++) if ((a.p3[i] || '') !== (b.p3[i] || '')) n++;
    return n;
  }
  function sameSheet(a, b) {
    if (!a || !b || madeOf(a) !== madeOf(b)) return false;
    var d = answersDiff(a, b), sbdOk = /^\d+$/.test(a.sbd || '') && a.sbd === b.sbd;
    return sbdOk ? d <= 3 : (d === 0 && (a.sbd || '') === (b.sbd || ''));
  }
  // Số báo danh của một lớp thường xếp cùng thứ tự với sổ điểm. Khi các bài đã chấm cho thấy đúng như vậy (từ 3 bài trở lên),
  // một bài mới mà số báo danh và số thứ tự đi ngược nhau thì phải để thầy cô xem lại, không tự lưu.
  function sbdNum(r) { return /^\d{3,}$/.test(r.sbd || '') ? parseInt(r.sbd, 10) : null; }
  function orderOk(res) {
    var n = sbdNum(res); if (n === null || res.stt === null || hasSbd()) return true;       // đã có số báo danh trong sổ điểm thì không cần suy theo thứ tự
    var ps = Object.keys(state.results).map(function (k) { var r = state.results[k]; return [sbdNum(r), r.stt, (r.sbd || '').length]; })
      .filter(function (p) { return p[0] !== null && p[2] === res.sbd.length && p[1] !== res.stt; }).sort(function (x, y) { return x[0] - y[0]; });
    if (ps.length < 3) return true;
    for (var i = 1; i < ps.length; i++) if (ps[i][1] <= ps[i - 1][1] || ps[i][0] === ps[i - 1][0]) return true;   // các bài cũ không theo quy luật: không xét
    return ps.every(function (p) { return p[0] !== n && (p[0] < n) === (p[1] < res.stt); });
  }
  function handleFiles(list, auto) {
    for (var i = 0; i < list.length; i++) queue.push({ file: list[i], auto: auto && list.length > 1 });
    pump();
  }
  // Mỗi lần chỉ đọc một ảnh (việc nặng), còn việc nhờ AI đọc tên chạy song song ở nền: chụp phiếu tiếp theo không phải chờ.
  function pump() {
    if (busy || !queue.length) { renderScan(); return; }
    var job = queue.shift(); busy = true; $('scanErr').hidden = true; renderScan();
    setTimeout(function () {
      readSheet(job.file).then(function (r) { busy = false; if (!r.ok) failJob(job, r.error); else afterRead(r, job); pump(); })
        .catch(function (e) { busy = false; failJob(job, (e && e.message) || 'Không đọc được ảnh này.'); pump(); });
    }, 30);
  }
  function failJob(job, msg) {
    $('scanErr').textContent = msg; $('scanErr').hidden = false;
    if (contOn() || job.auto) {
      var u = ''; try { u = job.file ? URL.createObjectURL(job.file) : ''; } catch (e) {}
      fails.unshift({ id: ++seq, url: u, error: msg }); fails.slice(12).forEach(function (f) { try { URL.revokeObjectURL(f.url); } catch (e) {} }); fails = fails.slice(0, 12);
    }
    renderScan();
  }
  function afterRead(r, job, res) {
    res = res || buildResult(r.read); var conf = aiConf();
    if (!conf || !r.crop || Date.now() < aiPauseUntil) return settle(res, r.url, job);
    // Đọc tên bằng Claude là nhánh riêng cho phiếu mà số báo danh không chỉ ra học sinh nào (không tô, tô sai, em chưa có số báo danh trong sổ):
    // phiếu đã nhận ra học sinh bằng số báo danh thì không hỏi Claude, đỡ tốn lượt dùng.
    if (conf.claude && res.stt !== null && !res.sbdNear) return settle(res, r.url, job);
    if (res.stt === null && sbdOtherClass(res.sbd)) return settle(res, r.url, job);      // phiếu của lớp khác: không dò tên trong lớp này, kẻo ghi nhầm cho em trùng tên
    naming++; renderScan();
    aiReadName(r.crop, conf).then(function (text) { aiFails = 0; decideWho(res, text); }, function (e) {
      res.who = { by: res.stt !== null ? 'sbd' : null, err: (e && e.message) || 'lỗi' };
      if (conf.claude) {
        if (e && e.code === 'not_granted') { state.ai.claude = false; persist(); renderAi(); toast('Claude chưa được phép đọc tên. Bật lại ở thẻ Thiết lập nếu thầy cô muốn dùng.', 6000); }
        else if (e && e.code === 'rate_limited') { aiPauseUntil = Date.now() + 120000; toast('Claude báo đã hết lượt lúc này, tạm chưa đọc tên trong ít phút. Thầy cô chọn học sinh theo họ tên trên ảnh.', 7000); }
        return;
      }
      aiWarm(true);
      if (++aiFails >= 3) { aiPauseUntil = Date.now() + 45000; aiFails = 0; toast('Máy chủ AI đang bận, tạm chưa đọc tên trong ít phút. Thầy cô chọn học sinh theo họ tên trên ảnh.', 6000); }
    }).then(function () { naming--; settle(res, r.url, job); });
  }
  // Phiếu đã đọc xong: rõ ràng thì lưu luôn, còn lại đưa vào danh sách chờ xem lại.
  function settle(res, url, job) {
    var auto = contOn() || job.auto, old = res.stt !== null ? state.results[res.stt] : null, s = student(res.stt);
    if (auto && old && sameSheet(old, res)) { liveCardSet(job, 'dup'); note('Phiếu của em ' + (s ? s.name : '') + ' đã chấm rồi, bỏ qua ảnh trùng.', false, job); return renderScan(); }
    if (auto && (state.pend || []).some(function (p) { return sameSheet(p.res, res) && /^\d+$/.test(res.sbd || ''); })) { liveCardSet(job, 'look', 'đã có trong danh sách chờ xem lại'); note('Phiếu này đã có trong danh sách chờ xem lại.', false, job); return renderScan(); }
    if (!orderOk(res)) { res.who = res.who || { by: 'sbd' }; res.who.order = true; }
    if (auto && isClean(res)) { commit(res, url); liveCardSet(job, 'ok'); note('Đã chấm: ' + res.stt + '. ' + (s ? s.name : '') + ' · ' + fmt(total(res)), true, job); }
    else {
      var p = addPend(res, url); liveCardSet(job, 'look', pendWhy(res));
      if (!contOn() && !cur && !live.on) openPend(p.id, false);                        // kiểu chấm từng phiếu: mở ngay để thầy cô xem
      else note('Thêm 1 phiếu cần xem lại: ' + pendWhy(res), false, job);
    }
    renderScan();
  }
  function note(msg, ok, job) {
    if (live.on) { $('liveLast').textContent = (job && job.no ? 'Bài ' + job.no + ': ' : '') + msg; $('liveLast').className = 'livelast' + (ok ? ' ok' : ''); if (!ok) beep(false); liveCount(); }
    else if (contOn() || (job && job.auto)) toast(msg, 2200);
  }
  /* ---------- phiếu chờ xem lại ---------- */
  function addPend(res, url) {
    var p = { id: Date.now().toString(36) + (++seq), res: res }; state.pend.push(p);
    if (url) { pimg[p.id] = url; idbDo('readwrite', function (st) { st.put(url, 'p' + p.id); }); }
    persist(); return p;
  }
  function dropPend(id) { state.pend = state.pend.filter(function (p) { return p.id !== id; }); delete pimg[id]; idbDo('readwrite', function (st) { st.delete('p' + id); }); persist(); }
  function pendUrl(id) { return pimg[id] ? Promise.resolve(pimg[id]) : idbGet('p' + id).then(function (u) { if (u) pimg[id] = u; return u; }); }
  function pendWhy(res) {
    var w = [], by = res.who && res.who.by, nf = relevantFlags(res).filter(needLook).length;
    var other = res.stt === null ? sbdOtherClass(res.sbd) : '';
    if (res.stt === null) w.push(other ? 'số báo danh của lớp ' + other : 'chưa rõ học sinh');
    else if (state.results[res.stt] || elsewhere(res.stt)) w.push('học sinh đã có bài chấm');
    else if (res.sbdNear) w.push('số báo danh đọc chưa chắc');
    else if (by === 'lech' || by === 'lech-nhe' || by === 'ten-chua-chac' || (res.who && res.who.order)) w.push('kiểm tra học sinh');
    if (!keyOf(res)) w.push('chưa rõ mã đề');
    if (nf) w.push(nf + ' ô tô cần xem');
    return w.length ? w.join(', ') : 'xem lại rồi lưu';
  }
  // Phiếu chờ kế tiếp để mở sau khi xử lý xong một phiếu: mở từ danh sách thì lấy phiếu đứng ngay sau; kiểu chấm từng phiếu thì lấy phiếu chưa xem lần nào.
  function nextPend(idx, fromList) {
    var p = fromList ? state.pend[idx] : (contOn() ? null : state.pend.filter(function (x) { return !x.seen; })[0]);
    if (p) openPend(p.id, fromList);
  }
  function pendIndex(id) { for (var i = 0; i < state.pend.length; i++) if (state.pend[i].id === id) return i; return -1; }
  function openPend(id, fromList) {
    var p = state.pend.filter(function (x) { return x.id === id; })[0]; if (!p || cur) return;
    pendUrl(id).then(function (u) {
      if (cur) return;
      p.seen = true; openReview(p.res, u, true); cur.pend = id; cur.fromList = !!fromList;
      $('rvSaveNext').hidden = !!fromList || live.on;
    });
  }
  function commit(res, url) {
    tlFill(res);
    if (state.remote) res.sent = false;            // máy chụp: đánh dấu chưa gửi về máy nạp dữ liệu
    state.results[res.stt] = res; lastSaved = [res.stt].concat(lastSaved.filter(function (s) { return s !== res.stt; })).slice(0, 6);
    if (url) { imgs[res.stt] = url; idbDo('readwrite', function (st) { st.put(url, String(res.stt)); }); }
    persist(); renderAll(); linkFlush();
  }

  /* ---------- thẻ Chấm bài ---------- */
  function renderScan() {
    var ok = ready(), n = state.cls ? state.cls.students.length : 0, d = doneCount();
    var kold = keyWarn(); $('scanNeed').hidden = ok || !!kold; $('btnCam').disabled = $('btnPick').disabled = !ok;
    if ($('keyOld')) { $('keyOld').hidden = !kold; if (kold) { $('keyOldTxt').textContent = kold.text; $('btnKeyOk').textContent = kold.btn; } }
    if ($('keyInfo')) { var kl = state.cls && state.col !== null ? keyLine() : ''; $('keyInfo').hidden = !kl; $('keyInfo').textContent = kl; }
    var nq = queue.length + (busy ? 1 : 0);
    $('busy').hidden = !(nq || naming);
    $('busyTxt').textContent = nq ? 'Đang đọc ' + nq + ' phiếu…' + (naming ? ' Đang tìm tên ' + naming + ' phiếu…' : '') : 'Đang tìm tên ' + naming + ' phiếu…';
    if ($('chkCont')) $('chkCont').checked = contOn();
    if ($('btnLive')) { $('btnLive').hidden = !LIVE_OK; $('btnLive').disabled = !ok; $('btnCam').classList.toggle('primary', !LIVE_OK); }
    renderPend(); otherClsHint();
    if ($('btnPendClear')) { $('btnPendClear').hidden = !((state.pend || []).length + fails.length); $('btnPendClear').textContent = 'Xoá tất cả ' + ((state.pend || []).length + fails.length) + ' phiếu chờ xem lại'; }
    if ($('btnReset2')) $('btnReset2').hidden = !localCount();
    if ($('needKey')) {
      var nk = state.remote && state.remote.need; $('needKey').hidden = !nk;
      if (nk) $('needKeyTxt').textContent = nk.old
        ? (nk.old.why === 'grade'
          ? 'Đáp án trên máy tính (file ' + nk.old.file + ') có vẻ là đáp án của KHỐI ' + nk.old.hint + ', nhưng lớp đang chấm là ' + nk.lop + '. Hãy nạp đúng đáp án của lớp này ngay tại đây. Chỉ bấm "Vẫn dùng đáp án này" nếu chắc chắn đây đúng là đáp án của lớp này.'
          : 'Đáp án của lớp ' + nk.lop + ' · ' + nk.col + ' trên máy tính ' + (nk.old.day ? 'nạp từ ngày ' + nk.old.day : 'đã nạp từ trước') + ' (file ' + nk.old.file + '), không phải nạp hôm nay. Nếu vẫn đúng đề này, bấm "Vẫn dùng đáp án này hôm nay". Nếu là kỳ kiểm tra khác, nạp file đáp án mới ngay tại đây.')
        : 'Lớp ' + nk.lop + ' · ' + nk.col + ' chưa có đáp án trên máy tính. Thầy cô nạp file đáp án (Excel BTPRO) của khối và môn này ngay tại đây, hoặc nạp trên máy tính.';
      if ($('btnKeyOk2') && nk && nk.old) $('btnKeyOk2').textContent = nk.old.why === 'grade' ? 'Vẫn dùng đáp án này' : 'Vẫn dùng đáp án này hôm nay';
      if ($('btnKeyOk2')) $('btnKeyOk2').hidden = !(nk && nk.old);
    }
    $('progTxt').textContent = d + '/' + n; $('progBar').style.width = (n ? 100 * d / n : 0) + '%';
    var mine = localCount(), unsent = Object.keys(state.results).filter(function (k) { return !state.results[k].sent; }).length;
    if ($('sendNote')) $('sendNote').hidden = !(state.remote && mine);
    if ($('sendNote') && state.remote && mine) $('sendNote').textContent = unsent ? 'Còn ' + unsent + ' bài chưa gửi về máy tính. Bài sẽ tự gửi khi nối lại.' : 'Đã gửi về máy tính ' + mine + '/' + mine + ' bài chấm trên máy này.';
    var box = $('recent'); box.textContent = '';
    var list = lastSaved.filter(function (s) { return state.results[s]; });
    $('recent').hidden = $('recentH').hidden = !list.length;
    list.forEach(function (stt) {
      var s = student(stt), r = state.results[stt], th = el('canvas', { width: 132, height: 187, className: 'thumb' });
      imgOf(stt).then(function (u) { if (u) return drawShot(th, u, r, 132); }).catch(function () {});
      box.appendChild(el('button', { type: 'button', on: { click: function () { openExisting(stt); } } },
        [th, el('span', { className: 'muted num', text: String(stt) }), el('span', { className: 'nm', text: s ? s.name : '' }), el('span', { className: 'sc num', text: fmt(total(r)) })]));
    });
  }

  function renderPend() {
    var box = $('pend'); if (!box) return; box.textContent = '';
    var n = state.pend.length + fails.length; $('pendH').hidden = box.hidden = !n; $('pendH').textContent = 'Cần xem lại (' + n + ')';
    fails.forEach(function (f) {
      box.appendChild(el('div', { className: 'failrow' }, [f.url ? el('img', { src: f.url, alt: 'Ảnh không đọc được' }) : null,
        el('span', { className: 'nm', text: 'Chụp lại phiếu này: ' + f.error }),
        el('button', { type: 'button', className: 'btn', text: 'Bỏ', on: { click: function () { try { URL.revokeObjectURL(f.url); } catch (e) {} fails = fails.filter(function (x) { return x !== f; }); renderScan(); } } })]));
    });
    state.pend.forEach(function (p) {
      var s = student(p.res.stt), cv = el('canvas', { width: 330, height: 50, className: 'strip' }), g = grade(p.res);
      pendUrl(p.id).then(function (u) { if (u) return loadImg(u).then(function (im) { var k = im.naturalWidth / T.W, b = T.nameLine; cv.getContext('2d').drawImage(im, b[0] * k, b[1] * k, (b[2] - b[0]) * k, (b[3] - b[1]) * k, 0, 0, cv.width, cv.height); }); }).catch(function () {});
      box.appendChild(el('button', { type: 'button', on: { click: function () { openPend(p.id, true); } } },
        [cv, el('span', { className: 'nm' }, [el('b', { text: s ? s.stt + '. ' + s.name : 'Chưa rõ học sinh' }), el('small', { text: pendWhy(p.res) })]), el('span', { className: 'sc num', text: g ? fmt(g.tn) : '–' })]));
    });
  }

  /* ---------- quét liên tục bằng camera trong app ----------
     Mở camera ngay trong trang. App dò tờ phiếu trong từng khung hình; khi phiếu nằm trọn trong khung và đứng yên thì tự chụp, đọc,
     rồi chờ đưa phiếu khác vào. Việc tìm tên và lưu bài chạy ở nền như khi chụp ảnh. */
  var live = { on: false, stream: null, timer: 0, prev: null, stable: 0, seenAt: 0, hold: false, holdAt: 0, doneC: null, lost: 0, lastRes: null, best: null, tries: 0, n: 0, small: null, snap: null, wake: null, force: false, ok: null, bad: null, bigT: 0, stillT: 0, thumbs: [], noneAt: 0, keep: 0 };
  var LIVE_OK = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && !!OMR.find && !!document.getElementById('live');
  // Tiếng báo: phát bằng thẻ audio để điện thoại đang gạt im lặng vẫn nghe được (âm thanh tạo từ mã, không cần file).
  function tone(freq, ms) {
    var sr = 16000, n = Math.round(sr * ms / 1000), b = new Uint8Array(44 + n), dv = new DataView(b.buffer), i;
    function w(o, t) { for (var k = 0; k < t.length; k++) b[o + k] = t.charCodeAt(k); }
    w(0, 'RIFF'); dv.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); w(36, 'data'); dv.setUint32(40, n, true);
    for (i = 0; i < n; i++) b[44 + i] = 128 + Math.round(115 * Math.min(1, i / 60, (n - i) / 500) * Math.sin(6.2832 * freq * i / sr));
    return 'data:audio/wav;base64,' + toB64(b);
  }
  function sndInit() {                       // gọi trong lúc người dùng bấm nút, để các lần phát sau không bị trình duyệt chặn
    if (live.ok) return;
    try {
      live.ok = new Audio(tone(1175, 220)); live.bad = new Audio(tone(311, 320));
      [live.ok, live.bad].forEach(function (a) { a.muted = true; var p = a.play(); if (p && p.then) p.then(function () { a.pause(); a.currentTime = 0; a.muted = false; }, function () { a.muted = false; }); });
    } catch (e) { live.ok = live.bad = null; }
  }
  function beep(good) {
    try { var a = good ? live.ok : live.bad; if (a) { a.currentTime = 0; var p = a.play(); if (p && p.catch) p.catch(function () {}); } } catch (e) {}
    try { if (navigator.vibrate) navigator.vibrate(good ? 90 : [70, 60, 70]); } catch (e) {}
  }
  // Ba trạng thái hiện bằng màu: chưa thấy phiếu (xám), thấy phiếu và đang chờ đứng yên (cam), đã chụp xong (xanh lá).
  function liveIdle(msg) { if (Date.now() > live.keep) liveState('', msg); }      // không đè lên thông báo lỗi vừa hiện
  function liveState(st, msg) { var L = $('live'); L.classList.toggle('seen', st === 'seen'); L.classList.toggle('done', st === 'done'); $('liveMsg').textContent = msg; }
  function liveCount() { $('liveCount').textContent = 'Đã chụp ' + live.n + ' · đã chấm ' + doneCount() + '/' + (state.cls ? state.cls.students.length : 0) + (state.pend.length ? ' · cần xem lại ' + state.pend.length : ''); }
  function liveShown(n, url, res) {          // báo thật rõ là đã chụp: chớp màn hình, tiếng bíp, rồi hiện chính ảnh vừa chụp đã đánh dấu đúng sai
    var f = $('liveFlash'); f.style.opacity = '0.85'; setTimeout(function () { f.style.opacity = '0'; }, 130);
    var big = $('liveBig'); big.textContent = '✓ Đã chụp bài số ' + n; big.hidden = false; clearTimeout(live.bigT); live.bigT = setTimeout(function () { big.hidden = true; }, 1300);
    beep(true);
    var still = $('liveStill');
    live.stillOff = 0;
    drawShot(still, url, res, 0, n, liveDoubt(res)).then(function () { if (live.on && live.card && live.card.n === n && live.stillOff !== n) still.hidden = false; }).catch(function () {});
    live.thumbs.push({ n: n, url: url, res: res }); live.thumbs = live.thumbs.slice(-4);
    var box = $('liveThumbs'); box.textContent = '';
    live.thumbs.forEach(function (t) {
      var cv = el('canvas', { width: 150, height: 212 }); drawShot(cv, t.url, t.res, 150).catch(function () {});
      box.appendChild(el('button', { type: 'button', 'aria-label': 'Xem ảnh đã đánh dấu của bài số ' + t.n, on: { click: function () { liveZoom(t); } } }, [cv, el('i', { text: String(t.n) })]));
    });
  }
  /* Bài vừa chụp ở lại trên màn hình để thầy cô đọc điểm rồi ghi vào phiếu:
     - ảnh bài đã đánh dấu (liveStill) che khung camera suốt lúc tờ phiếu còn nằm đó; nhấc phiếu ra thì camera hiện lại;
     - dải tên + điểm (liveCard) thì ở lại cho tới khi bài tiếp theo thật sự được chụp, vì lúc đưa tay vào ghi điểm, bàn tay che phiếu
       và camera không còn thấy phiếu nữa.
     Bài phải xem lại thì không hiện điểm, kẻo ghi vào phiếu một điểm chưa chắc. */
  function liveDoubt(res) { return !keyOf(res) || relevantFlags(res).some(needLook); }      // chính các ô đọc được còn chưa chắc (khác với "chưa rõ bài của em nào")
  function liveCardSet(job, st, why) {
    if (!live.on || !job || !job.live || !live.card || live.card.n !== job.no) return;
    live.card.st = st; live.card.why = why || ''; liveCardDraw();
  }
  function liveCardDraw() {
    var c = live.card, box = $('liveCard'); if (!box) return;
    box.hidden = !c; if (!c) return;
    var res = c.res, s = student(res.stt), g = grade(res), m = maxTN(), look = c.st === 'look', old = c.st === 'dup' && res.stt !== null ? state.results[res.stt] : null;
    var doubt = liveDoubt(res), noScore = look && doubt;
    var score = noScore ? 'Cần xem lại' : c.st === 'dup' ? (old ? fmt(total(old)) : '–') : c.st === 'ok' ? fmt(total(res)) : look ? (g ? fmt(g.tn) : '–') : (g && !doubt && res.stt !== null ? fmt(g.tn) : '…');
    box.className = 'livecard' + (noScore ? ' look' : '') + (look && !noScore ? ' warn' : '') + (c.st === 'wait' ? ' wait' : '');
    $('lcScore').textContent = score;
    $('lcName').textContent = s ? s.stt + '. ' + s.name : (c.st === 'wait' ? 'Đang tìm tên học sinh…' : 'Chưa rõ học sinh');
    var sub = 'Bài ' + c.n + (madeOf(res) ? ' · mã đề ' + madeOf(res) : '');
    if (look) sub += ' · cần xem lại: ' + (c.why || 'thầy cô kiểm tra');
    else if (c.st === 'dup') sub += ' · em này đã chấm trước đó, giữ điểm cũ';
    else if (c.st === 'ok') sub += ' · điểm trắc nghiệm' + (m !== null ? ', tối đa ' + fmt(m) : '');
    else sub += ' · đang kiểm tra…';
    $('lcSub').textContent = sub;
    box.setAttribute('aria-label', 'Bài vừa chấm: ' + $('lcName').textContent + ', ' + score + '. Bấm để xem ảnh bài');
  }
  function liveStillHide() { var st = $('liveStill'); if (!st.hidden) st.hidden = true; }
  function liveStillBack() { if (live.card && live.stillOff !== live.card.n && $('liveStill').width > 300) $('liveStill').hidden = false; }
  // Lần đọc mới (b) có còn là tờ vừa chụp (a) không. Dùng trong lúc quét liên tục: thầy cô đưa tay vào ghi điểm, bàn tay che mất một phần phiếu,
  // nên lần đọc lại thiếu câu so với lần chụp. Câu bị che (đọc ra trống) không tính là khác; chỉ tính câu mà cả hai lần đều đọc được.
  // - Cùng số báo danh đọc rõ: là tờ đó nếu không quá 3 câu trả lời khác đi (em khác tô nhầm số báo danh của bạn thì bài làm sẽ khác nhiều).
  // - Số báo danh bị che: chỉ nhận là tờ đó khi không câu nào khác đi.
  // Cả hai trường hợp, phần còn đọc được phải khớp ít nhất một nửa bài.
  function stillLast(a, b) {
    if (sameSheet(a, b)) return true;
    var da = a.sbd || '', db = b.sbd || '';
    if (!/^\d+$/.test(da)) return false;
    var ma = madeOf(a), mb = madeOf(b); if (/^\d+$/.test(mb) && mb.length === ma.length && ma !== mb) return false;
    if (db !== da && /^\d+$/.test(db) && db.length >= da.length) return false;            // số báo danh khác, đọc rõ: phiếu của em khác
    var conflict = 0, agree = 0, na = 0, nb = 0, i, j;
    function known(x) { return !!x && x.indexOf('*') < 0 && x.indexOf('?') < 0; }
    function cmp(x, y) { x = x || ''; y = y || ''; var ux = known(x), uy = known(y); if (ux) na++; if (uy) nb++; if (ux && uy) { if (x === y) agree++; else conflict++; } }
    for (i = 0; i < 40; i++) cmp(a.p1[i], b.p1[i]);
    for (i = 0; i < 8; i++) for (j = 0; j < 4; j++) cmp((a.p2[i] || [])[j], (b.p2[i] || [])[j]);
    for (i = 0; i < 6; i++) cmp(a.p3[i], b.p3[i]);
    if (agree < Math.max(4, na / 2)) return false;
    return db === da ? conflict <= 3 : (conflict === 0 && nb <= na);
  }
  function liveZoom(t) { drawShot($('zoomCv'), t.url, t.res, 0, t.n, liveDoubt(t.res) && !(t.res.stt !== null && state.results[t.res.stt] === t.res)).then(function () { $('zoom').hidden = false; $('zoom').scrollTop = 0; $('zoom').scrollLeft = 0; }); }
  function liveStart() {
    if (!ready()) return;
    if (!LIVE_OK) return toast('Trình duyệt này không mở được camera trong app. Thầy cô dùng nút Chụp từng phiếu.', 5000);
    sndInit();
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } } }).then(function (st) {
      live.stream = st; live.on = true; live.prev = null; live.stable = 0; live.seenAt = 0; live.hold = false; live.lost = 0; live.best = null; live.tries = 0; live.n = 0; live.lastRes = null; live.force = false; live.thumbs = []; live.noneAt = Date.now(); live.keep = 0; live.card = null; live.stillOff = 0;
      var v = $('liveVideo'); v.srcObject = st; var pl = v.play(); if (pl && pl.catch) pl.catch(function () {});
      $('live').hidden = false; $('liveBig').hidden = true; $('liveStill').hidden = true; $('liveThumbs').textContent = ''; $('liveLast').textContent = ''; liveCardDraw(); liveState('', 'Đưa trọn tờ phiếu vào khung hình'); liveCount();
      try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (w) { live.wake = w; }, function () {}); } catch (e) {}
      live.timer = setTimeout(liveTick, 400);
    }, function (e) {
      toast(e && e.name === 'NotAllowedError' ? 'Chưa được phép dùng camera. Hãy cho phép trang này dùng camera, hoặc dùng nút Chụp từng phiếu.' : 'Không mở được camera trong app. Thầy cô dùng nút Chụp từng phiếu.', 6000);
    });
  }
  function liveStop() {
    if (!live.on && !live.stream) return;
    live.on = false; clearTimeout(live.timer);
    if (live.stream) { try { live.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} } live.stream = null;
    var v = $('liveVideo'); try { v.pause(); v.srcObject = null; } catch (e) {}
    try { if (live.wake) live.wake.release(); } catch (e) {} live.wake = null;
    $('live').hidden = true; renderScan();
  }
  function liveDraw(q, W, H, good) {           // vẽ khung quanh tờ phiếu đang thấy; q: 4 góc theo tỉ lệ 0..1 của khung hình
    var cv = $('liveOv'), cw = cv.clientWidth, ch = cv.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
    var cx = cv.getContext('2d'); cx.clearRect(0, 0, cv.width, cv.height); if (!q) return;
    var k = Math.min(cw / W, ch / H) * dpr, ox = (cv.width - W * k) / 2, oy = (cv.height - H * k) / 2;
    cx.beginPath(); q.forEach(function (p, i) { var x = ox + p[0] * W * k, y = oy + p[1] * H * k; if (i) cx.lineTo(x, y); else cx.moveTo(x, y); }); cx.closePath();
    cx.lineWidth = 5 * dpr; cx.strokeStyle = good ? '#22c55e' : '#f59e0b'; cx.stroke();
    if (good) { cx.fillStyle = 'rgba(34,197,94,.16)'; cx.fill(); }
  }
  function quadC(q) { return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4]; }
  function liveTick() {
    if (!live.on) return;
    var v = $('liveVideo'), W = v.videoWidth, H = v.videoHeight;
    if (!W || !H || v.readyState < 2) { live.timer = setTimeout(liveTick, 200); return; }
    var sc = Math.min(1, 900 / Math.max(W, H)), w = Math.round(W * sc), h = Math.round(H * sc);
    var c = live.small || (live.small = document.createElement('canvas')); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    var cx = c.getContext('2d', { willReadFrequently: true }), f = null;
    try { cx.drawImage(v, 0, 0, w, h); f = OMR.find(OMR.grayFromRGBA(cx.getImageData(0, 0, w, h).data, w, h), w, h); } catch (e) {}
    var q = f ? f.quad.map(function (p) { return [p[0] / w, p[1] / h]; }) : null, now = Date.now();
    if (live.force) { live.prev = q; liveGrab(v, W, H, false); }       // bấm "Chụp ngay": chụp luôn, kể cả khi app chưa tự thấy phiếu
    else if (!q) {
      if (!live.noneAt) live.noneAt = now;
      live.stable = 0; live.prev = null; live.seenAt = 0;
      if (++live.lost >= 2 && live.hold) { live.hold = false; live.best = null; live.tries = 0; live.noneAt = now; liveIdle('Đưa phiếu tiếp theo vào khung hình'); }
      if (live.lost >= 3) liveStillHide();            // phiếu đã được nhấc ra (hoặc bị tay che): cho thấy lại camera
      else if (!live.hold && now - live.noneAt > 4000) liveIdle('Chưa nhận ra phiếu. Đưa máy lại gần cho rõ các ô vuông đen, hoặc bấm Chụp ngay');
      else if (!live.hold && live.lost === 2) liveIdle('Đưa trọn tờ phiếu vào khung hình');
    } else {
      if (!live.seenAt) live.seenAt = now;
      live.lost = 0; live.noneAt = 0;
      var move = live.prev ? Math.max.apply(null, q.map(function (p, i) { return Math.max(Math.abs(p[0] - live.prev[i][0]), Math.abs(p[1] - live.prev[i][1])); })) : 1;
      live.stable = move < 0.02 ? live.stable + 1 : 0; live.prev = q;
      if (!live.hold) liveStillHide();              // có phiếu mới đang đưa vào: phải thấy camera để đặt phiếu
      if (live.hold) {
        // Vẫn giữ trạng thái "đã chụp" cho tới khi phiếu rời khung hình. Phiếu nằm lâu hoặc lệch hẳn chỗ cũ thì đọc lại: là phiếu khác mới chụp tiếp.
        var qc = quadC(q), far = live.doneC && (Math.abs(qc[0] - live.doneC[0]) > 0.18 || Math.abs(qc[1] - live.doneC[1]) > 0.18);
        if ((far || now - live.holdAt > 6000) && live.stable >= 2) liveGrab(v, W, H, true);
      } else if (live.stable >= 2 || (now - live.seenAt > 1500 && move < 0.06)) liveGrab(v, W, H, false);   // cầm tay hơi rung vẫn chụp sau 1,5 giây
      else liveState('seen', 'Thấy phiếu rồi. Giữ yên máy…');
    }
    liveDraw(q, W, H, live.hold);
    live.timer = setTimeout(liveTick, 150);
  }
  function liveGrab(v, W, H, recheck) {
    var c = live.snap || (live.snap = document.createElement('canvas')), force = live.force, r; c.width = W; c.height = H; live.force = false; live.stable = 0;
    try { c.getContext('2d').drawImage(v, 0, 0, W, H); r = readImage(c, W, H); } catch (e) { r = { ok: false }; }
    if (!r.ok) {
      if (recheck) live.holdAt = Date.now();
      else if (force) { live.hold = false; live.keep = Date.now() + 3500; live.noneAt = Date.now(); liveState('', 'Chụp chưa được: ' + (r.error || 'không nhận ra phiếu')); beep(false); }
      else liveState('seen', 'Chưa đọc rõ: cần đủ sáng và thấy đủ các ô vuông đen');
      return;
    }
    var res = buildResult(r.read), bad = relevantFlags(res).filter(needLook).length + (keyOf(res) ? 0 : 3);
    if (live.lastRes && (force ? sameSheet(live.lastRes, res) : stillLast(live.lastRes, res))) {       // vẫn là tờ vừa chụp
      live.hold = true; live.holdAt = Date.now(); live.doneC = live.prev ? quadC(live.prev) : null; live.best = null; live.tries = 0;
      liveStillBack();
      liveState('done', '✓ Phiếu này đã chụp rồi (bài số ' + live.n + '). Nhấc phiếu ra để chụp bài tiếp'); return;
    }
    live.hold = false;
    if (!live.best || bad < live.best.bad) live.best = { r: r, res: res, bad: bad };
    if (live.best.bad > 0 && ++live.tries < 2 && !force) { liveState('seen', 'Đang đọc lại cho rõ. Giữ yên máy…'); return; }
    var b = live.best; live.best = null; live.tries = 0; live.hold = true; live.holdAt = Date.now(); live.lost = 0; live.doneC = live.prev ? quadC(live.prev) : null;
    live.lastRes = b.res; live.n++; live.card = { n: live.n, url: b.r.url, res: b.res, st: 'wait', why: '' }; liveShown(live.n, b.r.url, b.res); liveCount(); liveCardDraw();
    liveState('done', '✓ ĐÃ CHỤP bài số ' + live.n + '. Nhấc phiếu ra để chụp bài tiếp');
    var g = grade(b.res); $('liveLast').className = 'livelast'; $('liveLast').textContent = 'Bài ' + live.n + ': mã đề ' + (madeOf(b.res) || '?') + ' · trắc nghiệm ' + (g ? fmt(g.tn) : '–') + (aiConf() ? ' · đang tìm tên…' : '');
    afterRead(b.r, { auto: true, live: true, no: live.n }, b.res);
  }

  /* ---------- màn hình xem lại một phiếu ---------- */
  var imgCache = {};
  function loadImg(url) { if (!imgCache[url]) imgCache[url] = new Promise(function (ok, no) { var im = new Image(); im.onload = function () { ok(im); }; im.onerror = no; im.src = url; }); return imgCache[url]; }
  function drawOverlay(cx, k, res) {
    var key = keyOf(res); if (!key) return;
    var GOOD = '#16a34a', BAD = '#dc2626', AMB = '#d97706', R = T.R * k * 1.5;
    cx.lineWidth = Math.max(2, 1.4 * k);
    // Không vẽ gì đè vào trong ô: ảnh này dùng làm bằng chứng về bài làm lúc chấm, phải thấy rõ ô nào đã tô, ô nào còn trống.
    // Vòng liền quanh ô học sinh tô (xanh: đúng, đỏ: sai); vòng xanh đứt nét quanh ô đáp án đúng mà học sinh không tô.
    function ring(x, y, col, dash) {
      cx.beginPath(); cx.arc(x * k, y * k, R, 0, 6.2832); cx.strokeStyle = col;
      if (cx.setLineDash) cx.setLineDash(dash ? [R * 0.55, R * 0.5] : []);
      cx.stroke(); if (cx.setLineDash) cx.setLineDash([]);
    }
    function dot(x, y) { ring(x, y, GOOD, true); }
    function bar(x, y) { cx.fillStyle = AMB; cx.fillRect((x - 16) * k, (y - 2.5) * k, 5 * k, 5 * k); }
    var i, j;
    for (i = 0; i < key.p1.length; i++) {
      var b = (i / 10) | 0, y = T.p1Y[i % 10], a = res.p1[i], right = 'ABCD'.indexOf(key.p1[i]), xa = a ? 'ABCD'.indexOf(a) : -1;      // câu bỏ trống: không khoanh ô nào
      if (a === key.p1[i]) ring(T.p1X[b * 4 + xa], y, GOOD);
      else { if (xa >= 0) ring(T.p1X[b * 4 + xa], y, BAD); else bar(T.p1X[b * 4], y); dot(T.p1X[b * 4 + right], y); }
    }
    for (i = 0; i < key.p2.length; i++) for (j = 0; j < key.p2[i].length; j++) {
      var v = res.p2[i][j], rt = key.p2[i][j], y2 = T.p2Y[j], xv = v === 'Đ' ? 0 : v === 'S' ? 1 : -1, xr = rt === 'Đ' ? 0 : 1;
      if (v === rt) ring(T.p2X[i * 2 + xv], y2, GOOD);
      else { if (xv >= 0) ring(T.p2X[i * 2 + xv], y2, BAD); else bar(T.p2X[i * 2], y2); dot(T.p2X[i * 2 + xr], y2); }
    }
    cx.font = '600 ' + Math.round(9 * k) + 'px sans-serif'; cx.textBaseline = 'middle';
    for (i = 0; i < key.p3.length; i++) {
      var ok = sameAnswer(res.p3[i], key.p3[i]);
      cx.fillStyle = ok ? GOOD : BAD;
      cx.fillText((res.p3[i] || 'trống') + (ok ? '' : ' → ' + key.p3[i]), (T.p3X[i * 4] + 24) * k, (T.p3Minus - 22) * k);
    }
  }
  // Dòng ghi kết quả đóng ở lề trên của ảnh phiếu: học sinh, số báo danh, mã đề, điểm trắc nghiệm, số câu đúng từng phần.
  function drawStamp(cx, k, res, no) {
    var g = grade(res), st = student(res.stt), key = state.key, m = maxTN();
    var l1 = (no ? 'Bài số ' + no + ' · ' : '') + (st ? st.stt + '. ' + st.name : 'Chưa rõ học sinh') + (res.sbd ? ' · SBD ' + res.sbd : '');
    var l2 = 'Mã đề ' + (madeOf(res) || '?') + (g ? ' · Trắc nghiệm ' + fmt(g.tn) + '/' + fmt(m) + ' · Phần I: ' + g.n1 + '/' + key.n1 + (key.n2 ? ' · Phần II: ' + g.n2 + ' ý đúng' : '') + (key.n3 ? ' · Phần III: ' + g.n3 + '/' + key.n3 : '') : ' · chưa có đáp án của mã đề này');
    var x = 12 * k, y = 2 * k, w = (T.W - 24) * k, h = 36 * k;       // nằm gọn ở lề trên, không đè lên tên phiếu
    cx.fillStyle = '#ffffff'; cx.fillRect(x, y, w, h); cx.lineWidth = Math.max(2, 1.2 * k); cx.strokeStyle = '#c1121f'; cx.strokeRect(x, y, w, h);
    cx.textBaseline = 'middle'; cx.textAlign = 'left';
    cx.fillStyle = '#111827'; cx.font = '600 ' + Math.round(10.5 * k) + 'px sans-serif'; cx.fillText(l1, x + 8 * k, y + 10.5 * k, w - 16 * k);
    cx.fillStyle = '#c1121f'; cx.font = '700 ' + Math.round(12.5 * k) + 'px sans-serif'; cx.fillText(l2, x + 8 * k, y + 25.5 * k, w - 16 * k);
  }
  // Ghi điểm đã chấm vào ô ĐIỂM in sẵn trên phiếu (góc trên bên trái): số đỏ, to. Chữ có viền trắng, không tô nền, để vẫn thấy những gì đã viết trong ô.
  var SCORE_BOX = { x0: 34, x1: 145, y0: 138, y1: 254 };      // phần trống của ô ĐIỂM, tính theo điểm in (pt) của mẫu phiếu
  function drawScore(cx, k, res) {
    var g = grade(res); if (!g) return;
    var RED = '#d90429', cxm = (SCORE_BOX.x0 + SCORE_BOX.x1) / 2 * k, wmax = (SCORE_BOX.x1 - SCORE_BOX.x0 - 8) * k, m = maxTN();
    var ti = state.tlImp && state.tlImp.map[res.stt], tl = res.tl !== null && res.tl !== undefined ? res.tl : (ti ? ti.v : null);
    var put = function (txt, y, size, weight) {
      cx.font = weight + ' ' + Math.round(size * k) + 'px Arial, Helvetica, sans-serif';
      var w = cx.measureText(txt).width; if (w > wmax) { size = size * wmax / w; cx.font = weight + ' ' + Math.round(size * k) + 'px Arial, Helvetica, sans-serif'; }
      cx.lineJoin = 'round'; cx.lineWidth = Math.max(2, size * k * 0.14); cx.strokeStyle = '#ffffff'; cx.strokeText(txt, cxm, y * k);
      cx.fillStyle = RED; cx.fillText(txt, cxm, y * k);
    };
    cx.save(); cx.textAlign = 'center'; cx.textBaseline = 'middle';
    put(fmt(g.tn), tl === null ? 190 : 180, 54, '800');
    put('trắc nghiệm' + (m === null ? '' : ' / ' + fmt(m)), tl === null ? 228 : 213, 11, '700');
    if (tl !== null) put('TL ' + fmt(Number(tl)) + ' · Tổng ' + fmt(total(res)), 238, 13, '800');
    cx.restore();
  }
  // Vẽ ảnh phiếu đã đánh dấu: vòng xanh = tô đúng, vòng đỏ = tô sai, chấm xanh = đáp án đúng, ô cam = bỏ trống; kèm dòng ghi điểm.
  // width: bề ngang ảnh muốn vẽ (bỏ trống = cỡ gốc); no: số bài trong lượt quét (nếu có).
  // doubt = lần đọc còn chỗ chưa chắc (dùng ở màn hình quét liên tục): không ghi điểm vào ô ĐIỂM, kẻo thầy cô chép một điểm chưa chắc vào phiếu.
  function drawDoubt(cx, k) {
    var cxm = (SCORE_BOX.x0 + SCORE_BOX.x1) / 2 * k;
    cx.save(); cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.font = '800 ' + Math.round(17 * k) + 'px Arial, Helvetica, sans-serif';
    cx.lineJoin = 'round'; cx.lineWidth = Math.max(2, 3 * k); cx.strokeStyle = '#ffffff'; cx.fillStyle = '#b45309';
    ['CẦN', 'XEM LẠI'].forEach(function (t, i) { cx.strokeText(t, cxm, (184 + i * 22) * k); cx.fillText(t, cxm, (184 + i * 22) * k); });
    cx.restore();
  }
  function drawShot(cv, url, res, width, no, doubt) {
    return loadImg(url).then(function (im) {
      var w = width || im.naturalWidth, h = Math.round(w * im.naturalHeight / im.naturalWidth), k = w / T.W;
      cv.width = w; cv.height = h; var cx = cv.getContext('2d');
      cx.drawImage(im, 0, 0, w, h); drawOverlay(cx, k, res); if (doubt) drawDoubt(cx, k); else drawScore(cx, k, res);
      if (k >= 0.6) drawStamp(cx, k, res, no);      // ảnh thu nhỏ thì không ghi chữ
    });
  }
  function imgOf(stt) { return imgs[stt] ? Promise.resolve(imgs[stt]) : idbGet(String(stt)).then(function (u) { if (u) imgs[stt] = u; return u; }); }
  function picName(st, r) { return st.name.replace(/[\\/:*?"<>|]+/g, ' ') + ' (STT ' + st.stt + ') ' + fmt(total(r)) + '.jpg'; }
  function pad3(n) { return (n < 10 ? '00' : n < 100 ? '0' : '') + n; }
  // Các bài đã chấm theo đúng thứ tự chấm (thứ tự tờ phiếu trong xấp giấy), bài chấm trước đứng trước.
  function scanOrder() {
    return state.cls ? state.cls.students.filter(function (st) { return state.results[st.stt]; }).sort(function (a, b) { return (state.results[a.stt].t || 0) - (state.results[b.stt].t || 0) || a.stt - b.stt; }) : [];
  }
  /* Xem lần lượt từng bài theo thứ tự chấm, để thầy cô lật xấp phiếu và ghi điểm lên từng tờ. */
  var seq2 = { list: [], i: 0 };
  function seqOpen() {
    var list = scanOrder().map(function (st, k) { return { stt: st.stt, name: st.name, sbd: st.sbd || '', no: k + 1 }; });
    if (!list.length) return toast('Chưa có bài nào đã chấm.');
    if (state.seqRev) list.reverse();
    seq2 = { list: list, i: 0 }; $('seqRev').checked = !!state.seqRev; $('seq').hidden = false; seqShow();
  }
  function seqClose() { $('seq').hidden = true; }
  function seqGo(d) { var n = seq2.i + d; if (n < 0 || n >= seq2.list.length) return; seq2.i = n; seqShow(); }
  function seqShow() {
    var it = seq2.list[seq2.i], r = it && state.results[it.stt]; if (!r) return seqClose();
    var g = grade(r), n = seq2.list.length, tl = r.tl !== null && r.tl !== undefined;
    $('seqPos').textContent = 'Tờ ' + (seq2.i + 1) + '/' + n + ' · bài chấm thứ ' + it.no;
    $('seqName').textContent = it.name;
    $('seqInfo').textContent = 'STT ' + it.stt + (it.sbd ? ' · SBD ' + it.sbd : (r.sbd ? ' · SBD tô trên phiếu ' + r.sbd : '')) + ' · mã đề ' + (madeOf(r) || '?');
    $('seqScore').textContent = fmt(total(r));
    $('seqParts').textContent = g ? 'Trắc nghiệm ' + fmt(g.tn) + (tl ? ' + tự luận ' + fmt(r.tl) : '') : 'Chưa tính được điểm (mã đề không có trong đáp án)';
    $('seqPrev').disabled = seq2.i === 0; $('seqNext').disabled = seq2.i === n - 1;
    var cv = $('seqCv'), want = it.stt; cv.hidden = true;
    imgOf(it.stt).then(function (u) { if (!u || !seq2.list[seq2.i] || seq2.list[seq2.i].stt !== want) return; return drawShot(cv, u, r, 1000).then(function () { if (seq2.list[seq2.i] && seq2.list[seq2.i].stt === want) cv.hidden = false; }); }).catch(function () {});
    $('seq').querySelector('.body').scrollTop = 0;
  }
  function zipName(lop, col) { return ('anh bai da cham ' + (lop || '') + ' ' + (col || '')).replace(/\s+/g, '_').replace(/[\\/:*?"<>|]+/g, '') + '.zip'; }
  // Ảnh phiếu của một bài, đã đánh dấu đúng sai, dạng JPEG. Trả về null nếu máy này không còn ảnh của bài đó.
  function markedJpeg(cv, stt, r) {
    return imgOf(stt).then(function (u) {
      if (!u) return null;
      return drawShot(cv, u, r).then(function () { return new Promise(function (ok) { cv.toBlob(function (b) { if (!b) return ok(null); readFile(b).then(ok, function () { ok(null); }); }, 'image/jpeg', 0.82); }); });
    }).catch(function () { return null; });
  }
  // Tải về tất cả ảnh phiếu đã chấm, đã đánh dấu, gói trong một file .zip (mỗi học sinh một ảnh, tên file có số thứ tự, họ tên và điểm).
  function savePics() {
    var list = scanOrder(), btn = $('btnPics');
    if (!list.length) return toast('Chưa có bài nào để tải ảnh.');
    var files = [], miss = 0, cv = document.createElement('canvas'), i = 0, label = btn.textContent; btn.disabled = true;
    var done = function () {
      btn.disabled = false; btn.textContent = label;
      if (!files.length) return toast('Máy này không còn giữ ảnh của các bài đã chấm.', 5000);
      var col = colOf(); deliver(zipName(state.cls.lop, col ? col.label : ''), XlsTool.zipStore(files));
      if (miss) toast('Đã gói ' + files.length + ' ảnh. Có ' + miss + ' bài không còn ảnh trên máy này.', 6000);
    };
    var next = function () {
      if (i >= list.length) return done();
      var st = list[i++], r = state.results[st.stt]; btn.textContent = 'Đang tạo ảnh ' + i + '/' + list.length + '…';
      var no = i;
      markedJpeg(cv, st.stt, r).then(function (u8) { if (u8) files.push({ name: pad3(no) + ' ' + picName(st, r), bytes: u8 }); else miss++; }).then(next);
    };
    next();
  }

  /* ---------- kho ảnh: ảnh có đánh dấu của các lớp, các môn đã chấm, giữ trong app cho đến khi tải về ----------
     Khi đổi lớp hoặc đổi môn, ảnh của các bài vừa chấm được vẽ dấu đúng sai (lúc này còn đáp án) rồi cất vào IndexedDB dưới khoá "a:<mã kho>:<stt>".
     state.arch[mã kho] = { title, lop, col, items: { stt: { n: tên file, b: số byte } }, got: đã tải về chưa, t } */
  function archId() { var c = state.cls, col = colOf(); return c && col ? (c.bookId || c.fileName) + '|' + (c.lop || '') + '|' + col.label : null; }
  function archStat(a) { var n = 0, b = 0; Object.keys(a.items).forEach(function (k) { n++; b += a.items[k].b; }); return { n: n, b: b }; }
  function archTotal(onlyNew) { var n = 0, b = 0; Object.keys(state.arch || {}).forEach(function (id) { var a = state.arch[id]; if (onlyNew && a.got) return; var s = archStat(a); n += s.n; b += s.b; }); return { n: n, b: b }; }
  function mb(b) { return b >= 1048576 * 1024 ? fmt(Math.round(b / 1073741824 * 10) / 10) + ' GB' : fmt(Math.round(b / 1048576 * 10) / 10) + ' MB'; }
  // Cất ảnh của các bài đang chấm vào kho. Trả về { n: số ảnh đã cất, miss: bài không còn ảnh, full: true nếu trình duyệt hết chỗ }.
  function archiveCurrent() {
    var id = archId(), list = id && !state.remote ? state.cls.students.filter(function (st) { return state.results[st.stt]; }) : [];
    if (!list.length) return Promise.resolve({ n: 0, miss: 0, full: false });
    if (!state.arch) state.arch = {};
    var col = colOf(), a = state.arch[id] || { title: (state.cls.lop ? 'Lớp ' + state.cls.lop + ' · ' : '') + col.label, lop: state.cls.lop || '', col: col.label, items: {}, got: false, t: Date.now() };
    var cv = document.createElement('canvas'), i = 0, out = { n: 0, miss: 0, full: false };
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}      // xin trình duyệt đừng tự xoá dữ liệu của app
    return new Promise(function (ok) {
      var next = function () {
        if (i >= list.length || out.full) { if (out.n) { a.got = false; a.t = Date.now(); state.arch[id] = a; persist(); } return ok(out); }
        var st = list[i++], r = state.results[st.stt];
        toast('Đang cất ảnh ' + (a.lop ? 'lớp ' + a.lop + ' ' : '') + 'vào app: ' + i + '/' + list.length + '…', 20000);
        markedJpeg(cv, st.stt, r).then(function (u8) {
          if (!u8) { out.miss++; return; }
          return idbPut('a:' + id + ':' + st.stt, u8).then(function (y) { if (y) { a.items[st.stt] = { n: picName(st, r), b: u8.length, t: r.t || Date.now() }; out.n++; } else out.full = true; });
        }).then(next);
      };
      next();
    });
  }
  // Rời lớp / môn đang chấm: cất ảnh vào kho rồi mới làm tiếp. Nếu trình duyệt hết chỗ thì hỏi lại, không lặng lẽ bỏ ảnh.
  function leaveWork(then) {
    archiveCurrent().then(function (o) {
      var t = archTotal(true), go = function () { if (o.n) toast('Đã cất ' + o.n + ' ảnh vào app. App đang giữ ' + t.n + ' ảnh (' + mb(t.b) + ') chưa tải về: tải ở thẻ Bảng điểm.', 7000); else $('toast').hidden = true; then(); };
      if (!o.full) return go();
      ask('Trình duyệt không cho app lưu thêm ảnh nữa (hết chỗ), mới cất được ' + o.n + ' ảnh. Thầy cô nên bấm Không, tải ảnh lớp này về (thẻ Bảng điểm) rồi mới đổi. Vẫn đổi và bỏ các ảnh chưa cất?', 'Vẫn đổi').then(function (y) { if (y) go(); else { renderAll(); toast('Chưa đổi. Hãy tải ảnh ở thẻ Bảng điểm, rồi xoá bớt ảnh đã tải.', 7000); } });
    });
  }
  function archFiles(id) {
    var a = state.arch[id], keys = Object.keys(a.items).sort(function (x, y) { return (a.items[x].t || 0) - (a.items[y].t || 0) || x - y; }), files = [], i = 0;      // theo thứ tự chấm
    return new Promise(function (ok) {
      var next = function () { if (i >= keys.length) return ok(files); var k = keys[i++], no = i; idbGet('a:' + id + ':' + k).then(function (u8) { if (u8) files.push({ name: pad3(no) + ' ' + a.items[k].n.replace(/^\d+ (?=\S)/, ''), bytes: u8 }); next(); }); };
      next();
    });
  }
  function archDownload(id) {
    var a = state.arch[id]; if (!a) return;
    toast('Đang gói ảnh ' + a.title + '…', 20000);
    archFiles(id).then(function (files) {
      if (!files.length) return toast('Trình duyệt đã xoá mất ảnh của ' + a.title + '.', 6000);
      deliver(zipName(a.lop, a.col), XlsTool.zipStore(files)); a.got = true; persist(); renderArch();
      toast('Đã gói ' + files.length + ' ảnh ' + a.title + '. Kiểm tra file .zip đã về máy rồi hãy xoá ảnh khỏi app.', 7000);
    });
  }
  function archDelete(id) {
    var a = state.arch[id]; if (!a) return; var s = archStat(a);
    ask('Xoá ' + s.n + ' ảnh ' + a.title + ' khỏi app?' + (a.got ? '' : ' Ảnh này CHƯA tải về máy, xoá là mất.'), 'Xoá ảnh').then(function (y) {
      if (!y) return;
      Object.keys(a.items).forEach(function (k) { idbDo('readwrite', function (st) { st.delete('a:' + id + ':' + k); }); });
      delete state.arch[id]; persist(); renderArch();
    });
  }
  function renderArch() {
    var box = $('archBox'); if (!box) return;
    var ids = Object.keys(state.arch || {}).sort(function (x, y) { return state.arch[x].title.localeCompare(state.arch[y].title, 'vi', { numeric: true }); });
    box.hidden = !ids.length || !!state.remote; if (box.hidden) return;
    var list = $('archList'), tot = archTotal(false), wait = archTotal(true); list.textContent = '';
    ids.forEach(function (id) {
      var a = state.arch[id], s = archStat(a);
      list.appendChild(el('div', { className: 'archrow' }, [
        el('div', { className: 'nm' }, [el('b', { text: a.title }), el('small', { text: s.n + ' ảnh · ' + mb(s.b) + ' · ' + (a.got ? 'đã tải về' : 'chưa tải về') })]),
        el('button', { className: 'btn', type: 'button', text: 'Tải .zip', on: { click: function () { archDownload(id); } } }),
        el('button', { className: 'btn danger', type: 'button', text: 'Xoá', 'aria-label': 'Xoá ảnh ' + a.title + ' khỏi app', on: { click: function () { archDelete(id); } } })]));
    });
    var note = 'App đang giữ ' + tot.n + ' ảnh (' + mb(tot.b) + ')' + (wait.n ? ', trong đó ' + wait.n + ' ảnh chưa tải về' : ', đã tải về hết') + '. Ảnh chỉ nằm trong trình duyệt của máy này: thầy cô tải về máy cho chắc, tải xong có thể xoá khỏi app cho nhẹ.';
    $('archNote').textContent = note;
    try { if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(function (e) { if (e && e.quota) $('archNote').textContent = note + ' Trình duyệt còn cho app dùng thêm khoảng ' + mb(Math.max(0, e.quota - (e.usage || 0))) + '.'; }); } catch (e) {}
  }
  // Ô chọn học sinh: chỉ liệt kê các em CHƯA có bài chấm (và em đang gán cho phiếu này). all = true thì hiện cả lớp.
  function stuTaken(s) { return !!((state.results[s.stt] && s.stt !== cur.orig) || elsewhere(s.stt)); }
  function stuFill(all) {
    var sel = $('rvStu'), hid = 0; sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: 'Chọn học sinh chưa có bài' }));
    state.cls.students.forEach(function (s) {
      var taken = stuTaken(s);
      if (taken && !all && s.stt !== cur.res.stt) { hid++; return; }
      sel.appendChild(el('option', { value: String(s.stt), style: taken ? '' : 'color:#b3261e', text: s.stt + '. ' + s.name + (s.sbd ? ' · SBD ' + s.sbd : '') + (taken ? ' (đã chấm)' : '') }));
    });
    if (hid) sel.appendChild(el('option', { value: '__all', text: 'Hiện cả ' + hid + ' em đã chấm…' }));
    sel.value = cur.res.stt === null ? '' : String(cur.res.stt);
  }
  function stuPicks() {                  // danh sách bấm nhanh, màu đỏ: các em chưa có bài, hiện khi phiếu chưa rõ học sinh
    var box = $('rvPick'); if (!box) return; box.textContent = '';
    var show = cur && cur.res.stt === null; box.hidden = $('rvPickH').hidden = !show; if (!show) return;
    var left = state.cls.students.filter(function (s) { return !stuTaken(s) && !(state.pend || []).some(function (p) { return p.res.stt === s.stt; }); });
    $('rvPickH').textContent = left.length ? 'Còn ' + left.length + ' em chưa có bài. Bấm vào tên để chọn:' : 'Cả lớp đã có bài chấm. Nếu phiếu này chấm lại cho một em, chọn "Hiện cả … em đã chấm" ở ô Học sinh.';
    left.forEach(function (s) {
      box.appendChild(el('button', { type: 'button', text: s.stt + '. ' + s.name + (s.sbd ? ' · SBD ' + s.sbd : ''), on: { click: function () { var sel = $('rvStu'); sel.value = String(s.stt); sel.dispatchEvent(new Event('change', { bubbles: true })); } } }));
    });
  }
  function openReview(res, url, isNew) {
    cur = { res: JSON.parse(JSON.stringify(res)), url: url || null, isNew: isNew, orig: isNew ? null : res.stt };
    stuFill(false);
    var cs = $('rvCode'); cs.textContent = '';
    if (!keyOf(cur.res)) cs.appendChild(el('option', { value: '', text: 'Chọn mã đề' }));
    state.key.codes.forEach(function (c) { cs.appendChild(el('option', { value: c, text: c })); });
    cs.value = keyOf(cur.res) ? madeOf(cur.res) : '';
    $('rvRead').textContent = 'Đọc trên phiếu: số báo danh ' + (res.sbd || 'không tô') + ', mã đề ' + (res.made || 'không tô') + '.' + (oneCode() ? ' Đề chỉ có một mã (' + oneCode() + ') nên app chấm theo mã đó, không cần mã đề trên phiếu.' : '');
    $('rvSave').textContent = 'Lưu';
    var wh = res.who; $('rvWho').hidden = !(wh && (wh.text || wh.err));
    if (wh && wh.text) $('rvWho').textContent = 'Tên AI đọc được: ' + wh.text + '.';
    else if (wh && wh.err) $('rvWho').textContent = 'Chưa đọc được tên bằng AI (' + wh.err + '), đang dùng số báo danh.';
    $('rvTl').value = cur.res.tl === null || cur.res.tl === undefined ? '' : fmt(cur.res.tl);
    $('rvSaveNext').hidden = !isNew; $('rvSave').classList.toggle('full', false);
    $('rvDrop').textContent = isNew ? 'Bỏ phiếu này' : 'Xoá bài chấm này';
    $('rvTitle').textContent = isNew ? 'Kết quả đọc phiếu' : 'Bài đã chấm';
    $('rvEdit').open = false;
    var hasImg = !!cur.url; $('rvName').hidden = $('rvShot').hidden = !hasImg;
    if (hasImg) loadImg(cur.url).then(function (im) {
      var k = im.naturalWidth / T.W, nb = T.nameBox, cv = $('rvName');
      cv.getContext('2d').drawImage(im, nb[0] * k, nb[1] * k, (nb[2] - nb[0]) * k, (nb[3] - nb[1]) * k, 0, 0, cv.width, cv.height);
    });
    buildAnswers(); updateReview();
    $('review').hidden = false; $('review').querySelector('.body').scrollTop = 0;
  }
  function openExisting(stt) {
    var r = state.results[stt]; if (!r) return;
    if (imgs[stt]) return openReview(r, imgs[stt], false);
    idbGet(String(stt)).then(function (u) { if (u) imgs[stt] = u; openReview(r, u, false); });
  }
  function updateReview() {
    var res = cur.res, g = grade(res), k = state.key, m = maxTN(); stuPicks(); $('rvStu').classList.toggle('need', res.stt === null);
    $('rvScore').textContent = g ? fmt(round2(g.tn + (res.tl || 0))) : '–';
    $('rvParts').textContent = g ? 'Trắc nghiệm ' + fmt(g.tn) + '/' + fmt(m) + ' · I: ' + g.n1 + '/' + k.n1 + ' · II: ' + g.n2 + ' ý · III: ' + g.n3 + '/' + k.n3 : 'Chưa có mã đề nên chưa tính điểm';
    var box = $('rvFlags'); box.textContent = '';
    var by = res.who ? res.who.by : null, other = by === 'lech' ? student(res.who.sbdStt) : null;
    if (by === 'lech') box.appendChild(el('div', { className: 'alert', text: 'Số báo danh tô là của em ' + (other ? other.name : '?') + ', nhưng tên viết tay là em khác. App đang chọn theo tên viết tay, thầy cô kiểm tra lại.' }));
    if (by === 'lech-nhe') box.appendChild(el('div', { className: 'alert', text: 'Tên viết tay đọc được không khớp rõ với số báo danh. App đang chọn theo số báo danh, thầy cô kiểm tra lại.' }));
    if (res.who && res.who.order && by !== 'tay') box.appendChild(el('div', { className: 'alert', text: 'Số báo danh của phiếu này không theo thứ tự với các bài đã chấm. Thầy cô kiểm tra học sinh đã chọn.' }));
    if (by === 'ten-chua-chac') box.appendChild(el('div', { className: 'alert', text: 'Tên viết tay đọc chưa chắc. Thầy cô kiểm tra học sinh đã chọn.' }));
    var oth = res.stt === null ? sbdOtherClass(res.sbd) : '';
    if (res.sbdNear && res.stt !== null) box.appendChild(el('div', { className: 'alert', text: 'Số báo danh đọc được (' + res.sbd + ') không có trong lớp, gần giống nhất là của em ' + (student(res.stt) || {}).name + '. Thầy cô nhìn họ tên ở trên để kiểm tra.' }));
    if (res.stt === null && oth) box.appendChild(el('div', { className: 'alert', text: 'Số báo danh ' + res.sbd + ' là của lớp ' + oth + ', không phải lớp đang chấm. Phiếu này có thể để nhầm lớp.' }));
    else if (res.stt === null) box.appendChild(el('div', { className: 'alert', text: (res.who && res.who.text ? 'Tên đọc được và số báo danh đều không khớp' : 'Số báo danh không khớp') + ' học sinh nào trong lớp. Nhìn phần họ tên ở trên rồi chọn học sinh.' }));
    else if ((state.results[res.stt] && res.stt !== cur.orig) || elsewhere(res.stt)) box.appendChild(el('div', { className: 'alert', text: 'Học sinh này đã có bài chấm. Lưu sẽ thay bài cũ.' }));
    if (!keyOf(res)) box.appendChild(el('div', { className: 'alert', text: 'Mã đề tô trên phiếu không có trong file đáp án. Hãy chọn mã đề.' }));
    relevantFlags(res).forEach(function (f) { box.appendChild(el('div', { className: 'alert', text: flagText(f) })); });
    if (cur.url) drawShot($('rvShot'), cur.url, res);
    markAnswers();
  }
  function buildAnswers() {
    var box = $('rvAns'), k = state.key, res = cur.res, i, j; box.textContent = '';
    function head(t) { box.appendChild(el('b', { text: t, style: 'grid-column:1/-1;padding-top:6px' })); }
    function seg(opts, get, set, part, q, sub) {
      var w = el('div', { className: 'seg' });
      opts.forEach(function (o) {
        w.appendChild(el('button', { type: 'button', text: o, 'data-o': o, on: { click: function () {
          set(get() === o ? '' : o); res.edited = true;
          res.flags = (res.flags || []).filter(function (f) { return !(f.part === part && f.q === q && (sub === undefined || f.sub === sub)); });
          updateReview();
        } } }));
      });
      w._get = get; return w;
    }
    function row(label, ctrl) { var m = el('span', { className: 'mk' }); ctrl._mk = m; box.appendChild(el('span', { className: 'q', text: label })); box.appendChild(ctrl); box.appendChild(m); }
    if (k.n1) head('Phần I');
    for (i = 0; i < k.n1; i++) (function (i) { var s = seg(['A', 'B', 'C', 'D'], function () { return res.p1[i]; }, function (v) { res.p1[i] = v; }, 'p1', i); s._key = function (kk) { return kk.p1[i]; }; row(String(i + 1), s); })(i);
    if (k.n2) head('Phần II');
    for (i = 0; i < k.n2; i++) for (j = 0; j < 4; j++) (function (i, j) { var s = seg(['Đ', 'S'], function () { return res.p2[i][j]; }, function (v) { res.p2[i][j] = v; }, 'p2', i, j); s._key = function (kk) { return kk.p2[i] ? kk.p2[i][j] : ''; }; row((i + 1) + 'abcd'[j], s); })(i, j);
    if (k.n3) head('Phần III');
    for (i = 0; i < k.n3; i++) (function (i) {
      var inp = el('input', { id: 'rvP3_' + i, inputMode: 'decimal', value: res.p3[i], 'aria-label': 'Phần III câu ' + (i + 1), on: { input: function () { res.p3[i] = inp.value.trim(); res.edited = true; res.flags = (res.flags || []).filter(function (f) { return !(f.part === 'p3' && f.q === i); }); updateReview(); } } });
      inp._get = function () { return res.p3[i]; }; inp._key = function (kk) { return kk.p3[i]; }; inp._num = true; row(String(i + 1), inp);
    })(i);
  }
  function markAnswers() {
    var key = keyOf(cur.res);
    Array.prototype.forEach.call($('rvAns').children, function (c) {
      if (!c._get) return;
      var v = c._get(), right = key ? c._key(key) : null;
      if (c.classList.contains('seg')) Array.prototype.forEach.call(c.children, function (b) { var o = b.getAttribute('data-o'); b.setAttribute('aria-pressed', String(v === o)); b.classList.toggle('key', right === o); });
      var ok = key ? (c._num ? sameAnswer(v, right) : v === right) : null;
      c._mk.textContent = ok === null ? '' : ok ? '✓' : '✗'; c._mk.className = 'mk ' + (ok ? 'ok' : 'no');
    });
  }
  function closeReview() { cur = null; $('review').hidden = true; pump(); }
  function saveReview(next) {
    var res = cur.res;
    if (res.stt === null) return toast('Hãy chọn học sinh.');
    if (!keyOf(res)) return toast('Hãy chọn mã đề.');
    var go = function () {
      if (cur.orig !== null && cur.orig !== res.stt) { delete state.results[cur.orig]; delete imgs[cur.orig]; idbDo('readwrite', function (st) { st.delete(String(cur.orig)); }); linkSend({ t: 'delete', stt: cur.orig }); }
      var url = cur.url, pid = cur.pend, fromList = cur.fromList, idx = pid ? pendIndex(pid) : -1; commit(res, url); if (pid) dropPend(pid); cur = null; $('review').hidden = true;
      if (next && !queue.length && !busy) $('fCam').click();
      else if (pid) nextPend(idx, fromList);
      pump();
    };
    if ((state.results[res.stt] && res.stt !== cur.orig) || elsewhere(res.stt)) ask('Em ' + student(res.stt).name + ' đã có bài chấm. Thay bằng phiếu này?', 'Thay bài cũ').then(function (y) { if (y) go(); });
    else go();
  }
  function dropReview() {
    if (cur.isNew) {
      var pid = cur.pend, fromList = cur.fromList, idx = pid ? pendIndex(pid) : -1; if (pid) dropPend(pid);
      closeReview();
      if (pid) nextPend(idx, fromList);
      return;
    }
    var s = student(cur.orig);
    ask('Xoá bài chấm của em ' + (s ? s.name : '') + '?', 'Xoá').then(function (y) {
      if (!y) return;
      delete state.results[cur.orig]; delete imgs[cur.orig]; idbDo('readwrite', function (st) { st.delete(String(cur.orig)); });
      linkSend({ t: 'delete', stt: cur.orig });
      persist(); renderAll(); closeReview();
    });
  }

  /* ---------- thẻ Bảng điểm ---------- */
  function renderTable() {
    var tb = $('tbody'), c = state.cls, col = colOf(); tb.textContent = '';
    var d = doneCount(), n = c ? c.students.length : 0, sum = 0, cnt = 0, book = isBook() && !!col && !state.remote;
    if (book) loadInBook();
    if ($('dirtyNote')) { var db = state.remote ? [] : dirtyBooks(isBook() ? c.bookId : null).map(bookTitle); $('dirtyNote').hidden = !db.length; $('dirtyNote').textContent = db.length ? 'Sổ điểm có điểm chưa tải về máy: ' + db.join(', ') + '. Tải từng file ở thẻ Thiết lập, bước 1.' : ''; }
    if (!c) tb.appendChild(el('tr', null, [el('td', { colSpan: 6, className: 'l muted', text: 'Chưa nạp sổ điểm.' })]));
    else c.students.forEach(function (s) {
      var r = state.results[s.stt], g = r ? grade(r) : null, t = r ? total(r) : null;
      if (t !== null) { sum += t; cnt++; }
      var warn = r && relevantFlags(r).some(needLook);
      var name = r ? el('button', { type: 'button', text: s.name, on: { click: function () { openExisting(s.stt); } } }) : document.createTextNode(s.name);
      var tl = r ? el('input', { id: 'tl_' + s.stt, inputMode: 'decimal', className: 'num', 'aria-label': 'Điểm tự luận của ' + s.name, value: r.tl === null || r.tl === undefined ? '' : fmt(r.tl),
        on: { change: function (e) { var v = num(e.target.value); r.tl = e.target.value.trim() === '' ? null : (v === null || v < 0 ? r.tl : v); persist(); renderAll(); } } }) : null;
      var cells = [el('td', { className: 'num', text: String(s.stt) }),
        el('td', { className: 'l nm' }, [name, warn ? el('span', { className: 'pill warn', text: 'cần xem', style: 'margin-left:6px' }) : null])];
      if (r) cells.push(el('td', { className: 'num', text: madeOf(r) }), el('td', { className: 'num', text: g ? fmt(g.tn) : '' }), el('td', null, [tl]), el('td', { className: 'num tot', text: fmt(t) }));
      else {
        var ti = state.tlImp && state.tlImp.map[s.stt], gone = book && state.wrote && state.wrote[s.stt], have = book && inBook.id === inBookId() && inBook.sc ? (inBook.sc[s.stt] || {})[col.c] : undefined, kids;
        if (have === null || have === '') have = undefined;
        var hv = have === undefined ? '' : (isNaN(Number(have)) ? String(have) : fmt(Number(have)));
        if (elsewhere(s.stt)) kids = [el('span', { className: 'pill good', text: 'máy khác đã chấm' })];
        else if (gone) kids = [el('span', { className: 'pill warn', text: 'bài đã bỏ · điểm đã ghi trong sổ sẽ được xoá khi lưu' })];
        else if (have !== undefined) kids = [el('span', { className: 'pill idle', text: 'chưa chấm lần này · trong sổ đã có ' + (col.tl !== null ? 'TN ' : '') + hv }), document.createTextNode(' '),
          el('button', { className: 'btn mini danger', type: 'button', text: 'Xoá khỏi sổ', 'aria-label': 'Xoá điểm đang có trong sổ của ' + s.name, on: { click: function () {
            ask('Xoá điểm ' + (col.tl !== null ? 'trắc nghiệm ' : '') + hv + ' của em ' + s.name + ' ở cột ' + col.label + ' khỏi file sổ điểm giữ trong app? Chỉ dùng khi điểm này ghi nhầm.' + (col.tl !== null ? ' Điểm tự luận giữ nguyên.' : ''), 'Xoá điểm').then(function (y) { if (y) bookClearCell(s); });
          } } })];
        else kids = [el('span', { className: 'pill idle', text: ti ? 'chưa chấm trắc nghiệm · tự luận ' + fmt(ti.v) : 'chưa chấm' })];
        cells.push(el('td', { colSpan: 4 }, kids));
      }
      tb.appendChild(el('tr', null, cells));
    });
    $('sDone').textContent = d + '/' + n; $('sAvg').textContent = cnt ? fmt(Math.round(sum / cnt * 100) / 100) : '–'; $('sCol').textContent = col ? col.label : '–';
    $('btnDetail').disabled = $('btnCopy').disabled = !(cnt && col); if ($('btnPics')) $('btnPics').disabled = !cnt; if ($('btnSeq')) $('btnSeq').disabled = !localCount(); $('btnSave').disabled = !((cnt || pendingClears()) && col) || !!state.remote; $('btnReset').disabled = !localCount();
    renderTl();
    var name = c ? c.fileName : '';
    if (c && c.kind === 'chung' && !state.remote) {
      $('saveNote').textContent = 'File lưu ra là chính file ' + name + ' có thêm điểm lớp ' + c.lop + (col ? ': ' + (col.tl !== null ? 'điểm trắc nghiệm vào cột ' + col.label + ' TN, điểm tự luận vào cột ' + col.label + ' TL' : 'tổng điểm vào cột ' + col.label) : '') + '. Điểm các lớp đã lưu trước đó cũng nằm trong file này.' + (IOS ? ' Khi bảng chia sẻ hiện ra, chọn "Lưu vào Tệp" hoặc gửi qua Zalo, thư.' : '');
    } else {
  $('saveNote').textContent = !c ? '' : state.remote ? 'Máy này đang ghép với máy tính: file sổ điểm nằm trên máy tính, thầy cô bấm lưu điểm ở máy tính.' : (window.claude && window.claude.use && !/\.xlsx$/i.test(name))
      ? 'File lưu ra là chính file ' + name + ' đã có thêm điểm, đặt trong một file .zip (ứng dụng Claude chưa cho tải thẳng đuôi .xls). Bấm vào file .zip trong ứng dụng Tệp để lấy file sổ điểm.'
      : 'File lưu ra là chính file ' + name + ' đã có thêm điểm ở cột ' + (col ? col.label : '') + '.' + (IOS ? ' Khi bảng chia sẻ hiện ra, chọn "Lưu vào Tệp" hoặc gửi qua Zalo, thư.' : '');
    }
  }
  function deliver(name, bytes) {
    var ext = (name.split('.').pop() || '').toLowerCase();
    if (!dlPromise) {                      // trang chạy độc lập (ví dụ trên GitHub Pages)
      var type = ext === 'zip' ? 'application/zip' : ext === 'xls' ? 'application/vnd.ms-excel' : ext === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/octet-stream';
      var download = function () {
        var a = el('a', { href: URL.createObjectURL(new Blob([bytes], { type: type })), download: name });
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
        toast('Đã tải file ' + name); return true;
      };
      // iPhone, iPad: đưa file qua bảng chia sẻ để lưu vào Tệp hoặc gửi Zalo, thư
      if (IOS && navigator.canShare && navigator.share) {
        try {
          var f = new File([bytes], name, { type: type });
          if (navigator.canShare({ files: [f] })) return navigator.share({ files: [f] }).then(function () { toast('Đã chuyển file ' + name); return true; },
            function (e) { if (e && e.name === 'AbortError') { toast('Chưa lưu: thầy cô đã đóng bảng chia sẻ.'); return false; } return download(); });
        } catch (e) {}
      }
      return Promise.resolve(download());
    }
    return dlPromise.then(function (dl) {
      if (!dl) { toast('Màn hình này không lưu được file. Hãy mở trang trong trình duyệt, hoặc dùng "Sao chép cột điểm".', 6000); return false; }
      if (DL_OK.indexOf(ext) < 0) { bytes = XlsTool.zipStore([{ name: name, bytes: bytes }]); name = name.replace(/\.[^.]+$/, '') + '.zip'; }
      return dl.save({ filename: name, data: new Blob([bytes]) }).then(function () { toast('Đã lưu ' + name); return true; }, function (e) {
        toast(e && e.code === 'declined' ? 'Chưa lưu: thầy cô đã bấm huỷ.' : 'Không lưu được file' + (e && e.code ? ' (' + e.code + ')' : '') + '. Có thể dùng "Sao chép cột điểm".', 6000); return false;
      });
    });
  }
  function saveGradebook(sure) {
    if (sure !== true) {
      var cc0 = colOf(), split = isBook() && cc0 && cc0.tl !== null, warn = [], noTn = state.tlImp && !split ? Object.keys(state.tlImp.map).filter(function (k) { return !state.results[k]; }).length : 0;
      if (state.pend && state.pend.length) warn.push('còn ' + state.pend.length + ' phiếu chờ xem lại (ở thẻ Chấm bài) chưa được tính điểm');
      if (noTn) warn.push(noTn + ' em đã có điểm tự luận nhưng chưa chấm trắc nghiệm nên chưa có điểm ghi vào sổ');
      if (warn.length) { ask('Lưu ý: ' + warn.join('; ') + '. Vẫn lưu file sổ điểm?', 'Vẫn lưu').then(function (y) { if (y) saveGradebook(true); }); return; }
    }
    if (state.remote) return toast('File sổ điểm nằm trên máy tính. Hãy bấm lưu điểm ở máy tính.');
    if (isBook()) {
      if (!bookEdits().length) return toast('Chưa có điểm nào để lưu.');
      bookWrite().then(function (bytes) { var b = bookOf(state.cls.bookId); if (b) b.dirty = false; persist(); renderAll(); deliver(state.cls.fileName, bytes); }, function (e) { toast('Không ghi được vào file: ' + ((e && e.message) || 'lỗi không rõ'), 6000); });
      return;
    }
    var edits = [];
    state.cls.students.forEach(function (s) { var r = state.results[s.stt], t = r ? total(r) : null; if (t !== null) edits.push({ r: s.r, c: state.col, v: t }); });
    if (!edits.length) return toast('Chưa có điểm nào để lưu.');
    var out;
    try { out = XlsTool.writeScores(fromB64(state.cls.b64), edits, (state.cls.fileName.split('.').pop() || '').toLowerCase()); }
    catch (e) { return toast('Không ghi được vào file: ' + e.message, 6000); }
    deliver(state.cls.fileName, out.bytes);
  }
  function saveDetail() {
    var k = state.key, f = k.keys[k.codes[0]], head = ['STT', 'Họ và tên', 'SBD tô trên phiếu', 'Mã đề', 'Đúng Phần I', 'Ý đúng Phần II', 'Đúng Phần III', 'Điểm trắc nghiệm', 'Điểm tự luận', 'Điểm'], i, j;
    for (i = 0; i < k.n1; i++) head.push('I.' + (i + 1));
    for (i = 0; i < k.n2; i++) for (j = 0; j < f.p2[i].length; j++) head.push('II.' + (i + 1) + 'abcd'[j]);
    for (i = 0; i < k.n3; i++) head.push('III.' + (i + 1));
    var rows = [head];
    state.cls.students.forEach(function (s) {
      var r = state.results[s.stt], g = r ? grade(r) : null, row = [s.stt, s.name];
      if (r && g) {
        row.push(r.sbd, madeOf(r), g.n1, g.n2, g.n3, g.tn, r.tl === null || r.tl === undefined ? '' : r.tl, total(r));
        for (i = 0; i < k.n1; i++) row.push(r.p1[i] === '*' ? 'nhiều ô' : r.p1[i]);
        for (i = 0; i < k.n2; i++) for (j = 0; j < f.p2[i].length; j++) row.push(r.p2[i][j] === '*' ? 'nhiều ô' : r.p2[i][j]);
        for (i = 0; i < k.n3; i++) row.push(r.p3[i]);
      }
      rows.push(row);
    });
    var wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(rows); ws['!cols'] = [{ wch: 5 }, { wch: 26 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Bai lam');
    var col = colOf();
    deliver('bang_chi_tiet_' + (state.cls.lop || 'lop') + '_' + (col ? col.label : '') + '.xlsx', new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
  }
  function copyScores() {
    var lines = state.cls.students.map(function (s) { var r = state.results[s.stt], t = r ? total(r) : null; return s.stt + '\t' + s.name + '\t' + (t === null ? '' : fmt(t)); });
    try { navigator.clipboard.writeText(lines.join('\n')).then(function () { toast('Đã sao chép: STT, họ tên, điểm. Dán được vào Excel.'); }, function () { toast('Máy không cho sao chép ở màn hình này.'); }); }
    catch (e) { toast('Máy không cho sao chép ở màn hình này.'); }
  }
  function resetResults() {
    ask('Xoá toàn bộ ' + localCount() + ' bài đã chấm' + (state.pend && state.pend.length ? ' và ' + state.pend.length + ' phiếu chờ xem lại' : '') + (state.remote ? ' trên máy này' : ' của lớp này') + '? Sổ điểm và đáp án vẫn giữ.', 'Xoá kết quả').then(function (y) {
      if (!y) return; Object.keys(state.results).forEach(function (k) { linkSend({ t: 'delete', stt: Number(k) }); }); state.results = {}; state.pend = []; pimg = {}; fails = []; imgs = {}; lastSaved = []; idbClearImgs(); persist(); renderAll();
    });
  }

  /* ---------- nạp điểm tự luận từ app Chấm Tự Luận ----------
     App Chấm Tự Luận chạy trong Claude (AI chấm bằng tài khoản Claude của thầy cô). Điểm tự luận chuyển sang đây bằng file sao lưu .json
     của app đó (nút "Tải file sao lưu"). Ghép theo lớp và họ tên. Bài chưa có tên thì thầy cô tự chọn học sinh: app không tự ghép theo thứ tự. */
  var tlData = null, tlSel = {};
  function tlNum(v) { var n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : 0; }
  function tlExam(ex) {
    var qs = Array.isArray(ex.questions) ? ex.questions : [], k = Math.round(tlNum(ex.pick)), bank = k > 0 && k < qs.length;
    var maxs = qs.map(function (q) { return (q.criteria || []).reduce(function (a, c) { return a + tlNum(c.points); }, 0); }).sort(function (x, y) { return y - x; }).slice(0, bank ? k : qs.length);
    return { qs: qs, bank: bank, max: Math.round(maxs.reduce(function (a, b) { return a + b; }, 0) * 100) / 100 };
  }
  function tlScore(ex, r) {              // tính như app Chấm Tự Luận: cộng điểm từng ý của những câu học sinh làm, mỗi ý không quá điểm tối đa
    var info = tlExam(ex), ass = Array.isArray(r.assigned) ? r.assigned : [], sum = 0;
    info.qs.forEach(function (q) {
      if (info.bank && ass.indexOf(q.id) < 0) return;
      (q.criteria || []).forEach(function (c) { sum += Math.min(Math.max(tlNum(r.scores && r.scores[q.id] && r.scores[q.id][c.id]), 0), tlNum(c.points)); });
    });
    return Math.round(sum * 100) / 100;
  }
  function tlFill(res) { var m = state.tlImp && state.tlImp.map[res.stt]; if (m && (res.tl === null || res.tl === undefined)) res.tl = m.v; }
  function tlClsKey(c) { return fold(String(c || '').replace(/l[ớo]p/i, '')).replace(/ /g, ''); }
  function tlLoad(file) {
    if (state.remote) return toast('Điểm tự luận nạp ở máy tính, nơi có file sổ điểm.');
    if (!state.cls) return toast('Hãy nạp sổ điểm của lớp trước.');
    readFile(file).then(function (u8) {
      var d = null; try { d = JSON.parse(new TextDecoder('utf-8').decode(u8)); } catch (e) {}
      if (!d || d.app !== 'cham-tu-luan' || !Array.isArray(d.results) || !Array.isArray(d.exams)) return toast('Đây không phải file sao lưu của app Chấm Tự Luận (file .json tải bằng nút "Tải file sao lưu").', 6000);
      var exams = d.exams.filter(function (e) { return e && e.id && d.results.some(function (r) { return r && r.examId === e.id; }); });
      if (!exams.length) return toast('File sao lưu này chưa có bài tự luận nào được chấm.', 5000);
      tlData = { exams: exams, results: d.results.filter(function (r) { return r && r.examId; }) };
      var mine = tlClsKey(state.cls.lop), count = function (e, onlyMine) { return tlData.results.filter(function (r) { return r.examId === e.id && (!onlyMine || tlClsKey(r.cls) === mine); }).length; };
      var best = exams.slice().sort(function (x, y) { return (count(y, true) - count(x, true)) || (count(y) - count(x)) || ((y.updatedAt || 0) - (x.updatedAt || 0)); })[0];
      tlOpen(best.id, null);
    }).catch(function () { toast('Không đọc được file này.'); });
  }
  function tlRows(exId, cls) { return tlData.results.filter(function (r) { return r.examId === exId && tlClsKey(r.cls) === tlClsKey(cls); }).sort(function (x, y) { return (tlNum(x.stt) - tlNum(y.stt)) || ((x.updatedAt || 0) - (y.updatedAt || 0)); }); }
  function tlGuess(name) {               // tìm học sinh trong sổ điểm theo họ tên ghi ở bài tự luận
    var t = fold(name); if (!t) return null;
    var same = state.cls.students.filter(function (s) { return fold(s.name) === t; });
    if (same.length === 1) return { stt: same[0].stt, exact: true };
    if (same.length > 1) return null;    // trùng họ tên: để thầy cô chọn
    var m = matchName(name); return m && m.sure ? { stt: m.stt, exact: false } : null;
  }
  function tlOpen(exId, cls) {
    var ex = tlData.exams.filter(function (e) { return e.id === exId; })[0], mine = tlClsKey(state.cls.lop);
    var classes = []; tlData.results.forEach(function (r) { if (r.examId === exId && !classes.some(function (c) { return tlClsKey(c) === tlClsKey(r.cls); })) classes.push(r.cls || ''); });
    if (cls === null) cls = classes.filter(function (c) { return tlClsKey(c) === mine; })[0]; if (cls === undefined) cls = classes[0];
    var se = $('tlExam'); se.textContent = ''; tlData.exams.forEach(function (e) { se.appendChild(el('option', { value: e.id, text: e.title || 'Bài kiểm tra' })); }); se.value = exId;
    var sc = $('tlCls'); sc.textContent = ''; classes.forEach(function (c) { sc.appendChild(el('option', { value: c, text: c ? 'Lớp ' + c : '(chưa ghi lớp)' })); }); sc.value = cls;
    tlSel = {}; var used = {};
    tlRows(exId, cls).forEach(function (r) { var g = tlGuess(r.student); if (g && !used[g.stt]) { tlSel[r.id] = { stt: g.stt, how: g.exact ? 'ten' : 'gan' }; used[g.stt] = true; } else tlSel[r.id] = { stt: null, how: g ? 'trung' : '' }; });
    tlRender(); $('tlPanel').hidden = false; $('tlPanel').querySelector('.body').scrollTop = 0;
  }
  function tlRender() {
    var exId = $('tlExam').value, cls = $('tlCls').value, ex = tlData.exams.filter(function (e) { return e.id === exId; })[0], info = tlExam(ex), rows = tlRows(exId, cls);
    var cnt = {}; rows.forEach(function (r) { var k = tlSel[r.id] && tlSel[r.id].stt; if (k !== null && k !== undefined) cnt[k] = (cnt[k] || 0) + 1; });
    var done = rows.filter(function (r) { return tlSel[r.id] && tlSel[r.id].stt !== null; }).length, dup = Object.keys(cnt).filter(function (k) { return cnt[k] > 1; }).length, tn = maxTN();
    var notes = [rows.length + ' bài tự luận · đã ghép ' + done + ' · chưa ghép ' + (rows.length - done) + '.'];
    if (tlClsKey(cls) !== tlClsKey(state.cls.lop)) notes.push('Lưu ý: bài tự luận ghi lớp ' + (cls || '(trống)') + ', còn sổ điểm đang mở là lớp ' + state.cls.lop + '.');
    if (tn !== null) notes.push('Điểm tối đa: trắc nghiệm ' + fmt(tn) + ' + tự luận ' + fmt(info.max) + ' = ' + fmt(Math.round((tn + info.max) * 100) / 100) + '.');
    $('tlInfo').textContent = notes.join(' ');
    $('tlWarn').hidden = !dup; $('tlWarn').textContent = dup ? 'Có học sinh đang được chọn cho hai bài tự luận (dòng tô đỏ). Mỗi học sinh chỉ ghép một bài.' : '';
    $('btnTlApply').disabled = !done || !!dup; $('btnTlApply').textContent = done ? 'Ghi điểm tự luận cho ' + done + ' học sinh' : 'Ghi điểm tự luận';
    var box = $('tlList'); box.textContent = '';
    rows.forEach(function (r) {
      var cur = tlSel[r.id] || { stt: null, how: '' }, sel = el('select', { 'aria-label': 'Học sinh của bài số ' + (r.stt || '') });
      sel.appendChild(el('option', { value: '', text: 'Chưa ghép' }));
      state.cls.students.forEach(function (s) { sel.appendChild(el('option', { value: String(s.stt), text: s.stt + '. ' + s.name })); });
      sel.value = cur.stt === null ? '' : String(cur.stt);
      sel.addEventListener('change', function () { tlSel[r.id] = { stt: sel.value === '' ? null : parseInt(sel.value, 10), how: 'tay' }; tlRender(); });
      var tag = cur.stt === null ? (cur.how === 'trung' ? 'trùng tên với bài khác, thầy cô chọn' : (r.student ? 'không thấy tên này trong sổ điểm' : 'bài chưa có tên, thầy cô chọn')) : cur.how === 'ten' ? 'khớp họ tên' : cur.how === 'gan' ? 'tên gần giống, thầy cô kiểm tra' : 'thầy cô chọn';
      box.appendChild(el('div', { className: 'tlrow' + (cur.stt !== null && cnt[cur.stt] > 1 ? ' bad' : cur.stt === null || cur.how === 'gan' ? ' ask' : '') }, [
        el('div', { className: 'tlhead' }, [el('b', { text: 'Bài số ' + (r.stt || '?') }), el('span', { className: 'nm', text: r.student || '(chưa có tên)' }), el('span', { className: 'sc num', text: fmt(tlScore(ex, r)) })]),
        sel, el('small', { text: tag })]));
    });
  }
  function tlApply() {
    var exId = $('tlExam').value, cls = $('tlCls').value, ex = tlData.exams.filter(function (e) { return e.id === exId; })[0], rows = tlRows(exId, cls), map = {}, n = 0;
    rows.forEach(function (r) { var k = tlSel[r.id] && tlSel[r.id].stt; if (k !== null && k !== undefined) { map[k] = { v: tlScore(ex, r), n: r.stt || null }; n++; } });
    if (!n) return;
    tlClear(true);
    state.tlImp = { title: ex.title || 'Bài kiểm tra', cls: cls, at: Date.now(), max: tlExam(ex).max, total: rows.length, map: map };
    Object.keys(map).forEach(function (k) { if (state.results[k]) state.results[k].tl = map[k].v; });
    persist(); $('tlPanel').hidden = true; tlData = null; renderAll();
    toast('Đã ghi điểm tự luận cho ' + n + ' học sinh.' + (rows.length > n ? ' Còn ' + (rows.length - n) + ' bài tự luận chưa ghép.' : ''), 5000);
  }
  function tlClear(quiet) {              // bỏ điểm tự luận đã nạp; điểm thầy cô tự sửa tay sau đó thì giữ nguyên
    var old = state.tlImp; if (!old) return;
    Object.keys(old.map).forEach(function (k) { var r = state.results[k]; if (r && r.tl === old.map[k].v) r.tl = null; });
    state.tlImp = null; if (!quiet) { persist(); renderAll(); toast('Đã bỏ điểm tự luận đã nạp.'); }
  }
  function renderTl() {
    if (!$('tlBox')) return;
    $('tlBox').hidden = !state.cls || !!state.remote; var t = state.tlImp;
    $('btnTlClear').hidden = !t; $('btnTl').textContent = t ? 'Nạp lại điểm tự luận' : 'Nạp điểm tự luận';
    $('tlNote').textContent = t ? 'Đã nạp điểm tự luận của ' + Object.keys(t.map).length + '/' + t.total + ' bài (đề "' + t.title + '"' + (t.cls ? ', lớp ' + t.cls : '') + '). Điểm ghi vào sổ = trắc nghiệm + tự luận.'
      : 'Lấy điểm từ app Chấm Tự Luận trong Claude: ở app đó vào mục Đề & đáp án, bấm "Tải file sao lưu", rồi chọn file .json đó ở đây.';
  }

  /* ---------- tự nhận tên học sinh bằng AI ----------
     Cắt riêng dòng "Họ và tên" từ ảnh chụp, gửi đến Gemini (Google) để chép lại chữ viết tay.
     Việc dò tên trong danh sách lớp làm ngay trên máy: danh sách lớp không gửi đi. */
  function aiConf() { if (claudeAsk && claudeImg && state.ai && state.ai.claude && !state.remote) return CLAUDE_CONF; if (!AI_OK) return null; if (state.ai && state.ai.key) return state.ai; return (state.remote && state.remote.ai) || null; }
  function nameCrop(im, k, W0, H0, r) {      // k: tỉ lệ ảnh gốc so với ảnh đã thu nhỏ để đọc phiếu
    var b = T.nameLine, q = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].map(function (p) { var s = r.toPhoto(p[0], p[1]); return [s[0] * k, s[1] * k]; });
    var xs = q.map(function (p) { return p[0]; }), ys = q.map(function (p) { return p[1]; });
    var bx = Math.max(0, Math.floor(Math.min.apply(null, xs)) - 2), by = Math.max(0, Math.floor(Math.min.apply(null, ys)) - 2);
    var bw = Math.min(W0, Math.ceil(Math.max.apply(null, xs)) + 2) - bx, bh = Math.min(H0, Math.ceil(Math.max.apply(null, ys)) + 2) - by;
    if (bw < 60 || bh < 12) return null;
    var src = document.createElement('canvas'); src.width = bw; src.height = bh;
    var sx = src.getContext('2d', { willReadFrequently: true }); sx.drawImage(im, bx, by, bw, bh, 0, 0, bw, bh);
    var sd = sx.getImageData(0, 0, bw, bh).data;
    var top = Math.sqrt(Math.pow(q[1][0] - q[0][0], 2) + Math.pow(q[1][1] - q[0][1], 2));
    var ow = Math.max(300, Math.min(1400, Math.round(top))), oh = Math.round(ow * (b[3] - b[1]) / (b[2] - b[0]));
    var out = document.createElement('canvas'); out.width = ow; out.height = oh;
    var ox = out.getContext('2d'), od = ox.createImageData(ow, oh), d = od.data;
    for (var v = 0; v < oh; v++) {
      var t = (v + 0.5) / oh, lx = q[0][0] + (q[3][0] - q[0][0]) * t, ly = q[0][1] + (q[3][1] - q[0][1]) * t, rx = q[1][0] + (q[2][0] - q[1][0]) * t, ry = q[1][1] + (q[2][1] - q[1][1]) * t;
      for (var u = 0; u < ow; u++) {
        var s = (u + 0.5) / ow, x = lx + (rx - lx) * s - bx, y = ly + (ry - ly) * s - by, o = (v * ow + u) * 4;
        var xi = Math.max(0, Math.min(bw - 2, Math.floor(x))), yi = Math.max(0, Math.min(bh - 2, Math.floor(y))), ax = Math.max(0, Math.min(1, x - xi)), ay = Math.max(0, Math.min(1, y - yi)), p = (yi * bw + xi) * 4;
        for (var c = 0; c < 3; c++) d[o + c] = (sd[p + c] * (1 - ax) + sd[p + 4 + c] * ax) * (1 - ay) + (sd[p + bw * 4 + c] * (1 - ax) + sd[p + bw * 4 + 4 + c] * ax) * ay;
        d[o + 3] = 255;
      }
    }
    ox.putImageData(od, 0, 0);
    return out.toDataURL('image/jpeg', 0.88);
  }
  function aiError(status, body) {
    var msg = body && body.error && body.error.message ? String(body.error.message) : '', e;
    if (status === 400 && /API key/i.test(msg)) return new Error('khoá API không đúng');
    if (status === 401 || status === 403) return new Error('khoá API bị từ chối');
    if (status === 429) { e = new Error('hết lượt gọi miễn phí lúc này'); e.cool = 60000; }
    else if (status === 503 || status === 500) { e = new Error('máy chủ Gemini đang quá tải'); e.cool = 120000; }
    else if (status === 404) { e = new Error('model không còn dùng được'); e.cool = 6 * 3600000; }
    else return new Error('máy chủ AI báo lỗi ' + status);
    e.busy = true; return e;                 // lỗi tạm thời hoặc riêng của một model: thử model khác
  }
  function aiFetch(url, opts, ms) {          // gọi máy chủ AI có giới hạn thời gian chờ
    var ctl = window.AbortController ? new AbortController() : null, timer = setTimeout(function () { if (ctl) ctl.abort(); }, ms);
    if (ctl) opts.signal = ctl.signal;
    return fetch(url, opts).then(function (rs) { return rs.json().catch(function () { return {}; }).then(function (j) { clearTimeout(timer); if (!rs.ok) throw aiError(rs.status, j); return j; }); },
      function () { clearTimeout(timer); var e = new Error('máy chủ Gemini không trả lời kịp'); e.busy = true; e.cool = 120000; throw e; });
  }
  function aiPost(conf, model, parts, json, ms) {
    var body = { contents: [{ parts: parts }] };
    if (json) body.generationConfig = { temperature: 0, responseMimeType: 'application/json' };
    return aiFetch(AI_API + '/models/' + encodeURIComponent(model) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': conf.key }, body: JSON.stringify(body) }, ms).then(function (j) {
      var c = j.candidates && j.candidates[0], ps = c && c.content && c.content.parts ? c.content.parts : [];
      return ps.map(function (p) { return p.text || ''; }).join('');
    });
  }
  // danh sách model Flash mà khoá này gọi được, bản mới trước, bản "lite" sau
  function aiList(key) {
    return aiFetch(AI_API + '/models?pageSize=200', { headers: { 'x-goog-api-key': key } }, 10000).then(function (j) {
      var names = (j.models || []).filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0; })
        .map(function (m) { return String(m.name || '').replace('models/', ''); }).filter(function (n) { return /^gemini-\d+(\.\d+)?-flash(-lite)?$/.test(n); });
      var ver = function (n) { return parseFloat(n.split('-')[1]); }, lite = function (n) { return /lite/.test(n) ? 1 : 0; };
      names.sort(function (a, b) { return (lite(a) - lite(b)) || (ver(b) - ver(a)); });
      return names.slice(0, 6);
    });
  }
  var aiCool = {}, aiWarmAt = 0;             // aiCool: model đang bận, tạm bỏ qua đến thời điểm này
  function aiOrder(conf) {
    var list = conf.models && conf.models.length ? conf.models.slice() : [AI_MODEL], k = list.indexOf(conf.model);
    if (k > 0) { list.splice(k, 1); list.unshift(conf.model); }
    var now = Date.now(), ok = list.filter(function (m) { return !(aiCool[m] > now); });
    var rest = list.filter(function (m) { return aiCool[m] > now && aiCool[m] - now < 900000; }).sort(function (x, y) { return aiCool[x] - aiCool[y]; });
    ok = ok.concat(rest);                    // model vừa báo bận xếp cuối, model đã bị gỡ (nghỉ dài) thì bỏ hẳn
    return ok.length ? ok : list;
  }
  // Gọi model ưu tiên trước. Sau 2,5 giây chưa có trả lời, hoặc model báo lỗi, thì gọi thêm model kế tiếp; ai trả lời trước thì dùng.
  function aiAsk(conf, parts, json) {
    var order = aiOrder(conf);
    return new Promise(function (ok, no) {
      var i = 0, live = 0, done = false, last = null, timer = null;
      var end = function (fn, v) { if (done) return; done = true; clearTimeout(timer); clearTimeout(dead); fn(v); };
      var dead = setTimeout(function () { end(no, last || new Error('máy chủ Gemini không trả lời kịp')); }, 15000);
      var launch = function () {
        clearTimeout(timer); if (done || i >= order.length) return;
        var m = order[i++]; live++;
        aiPost(conf, m, parts, json, 12000).then(function (txt) {
          live--; if (done) return;
          if (conf.model !== m) { conf.model = m; persist(); renderAi(); }
          end(ok, txt);
        }, function (e) {
          live--; if (e.cool) aiCool[m] = Date.now() + e.cool;
          if (done) return; last = e;
          if (i < order.length) launch(); else if (!live) end(no, last);
        });
        if (i < order.length) timer = setTimeout(launch, 2500);
        else { clearTimeout(dead); dead = setTimeout(function () { end(no, last || new Error('máy chủ Gemini không trả lời kịp')); }, 6000); }   // đã gọi hết các model: chờ thêm 6 giây là cùng
      };
      launch();
    });
  }
  // Hỏi thử mọi model một câu ngắn để biết model nào đang trả lời, rồi ưu tiên model đó cho những lần đọc tên sau.
  function aiWarm(force) {
    var conf = aiConf(); if (!conf || conf.claude) return Promise.resolve(null);
    if (!force && Date.now() - aiWarmAt < 600000) return Promise.resolve(null);
    aiWarmAt = Date.now();
    var ready = conf.models && conf.models.length ? Promise.resolve() : aiList(conf.key).then(function (ms) { if (ms.length) { conf.models = ms; persist(); } });
    return ready.then(function () {
      var t0 = Date.now(), early = false;
      return Promise.all((conf.models || []).map(function (m) {
        return aiPost(conf, m, [{ text: 'Trả lời đúng một từ: OK' }], false, 6000).then(function () {
          delete aiCool[m];
          if (!early) { early = true; if (conf.model !== m) { conf.model = m; persist(); renderAi(); } }   // model trả lời đầu tiên: dùng tạm ngay
          return { m: m, ms: Date.now() - t0 };
        }, function (e) { if (e.cool) aiCool[m] = Date.now() + e.cool; return { m: m, err: e }; });
      }));
    }).then(function (rs) {
      var good = rs.filter(function (r) { return !r.err; }); if (!good.length) return null;
      var pick = good.filter(function (r) { return r.ms <= 4000; })[0] || good.slice().sort(function (x, y) { return x.ms - y.ms; })[0];   // model mới nhất trong số trả lời nhanh
      if (conf.model !== pick.m) { conf.model = pick.m; persist(); }
      renderAi(); return pick.m;
    }).catch(function () { return null; });
  }
  function aiReadName(cropUrl, conf) {
    var prompt = 'Ảnh là một dòng trên phiếu trả lời trắc nghiệm của học sinh Việt Nam: sau dòng chữ in "4. Họ và tên thí sinh:" là họ tên do học sinh viết tay. Hãy chép lại đúng họ tên viết tay đó, có đủ dấu tiếng Việt, không kèm chữ in. Trả về JSON dạng {"ten": "..."}. Nếu không có chữ viết tay hoặc không đọc được thì "ten" là chuỗi rỗng.';
    var pick = function (txt) {
      var m = /\{[\s\S]*\}/.exec(txt || ''), name = '';
      try { name = m ? String(JSON.parse(m[0]).ten || '') : ''; } catch (e) { name = ''; }
      return name.replace(/\s+/g, ' ').trim().slice(0, 80);
    };
    if (conf.claude) return claudeRun(function () { return claudeAsk(prompt, { images: [dataBlob(cropUrl)], modelTier: 'default', cache: false }); }).then(function (r) { return pick(r && r.text); }, function (e) {
      var er = new Error(e && e.code === 'rate_limited' ? 'Claude báo đã hết lượt lúc này' : e && e.code === 'not_granted' ? 'chưa được phép hỏi Claude' : 'Claude chưa trả lời được'); er.code = e && e.code; throw er;
    });
    return aiAsk(conf, [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: cropUrl.split(',')[1] } }], true).then(pick);
  }
  // so tên đọc được với danh sách lớp: bỏ dấu, không phân biệt hoa thường, chịu được vài chữ đọc sai
  function fold(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function lev(a, b) {
    var m = a.length, n = b.length, prev = [], i, j; if (!m || !n) return Math.max(m, n);
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) { var curRow = [i]; for (j = 1; j <= n; j++) curRow[j] = Math.min(prev[j] + 1, curRow[j - 1] + 1, prev[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1)); prev = curRow; }
    return prev[n];
  }
  function sim(a, b) { var L = Math.max(a.length, b.length); return L ? 1 - lev(a, b) / L : 0; }
  function matchName(text) {
    var t = fold(text).replace(/^(4 )?ho va ten( thi sinh)? ?/, ''); if (t.length < 2 || !state.cls) return null;
    var given = t.split(' ').pop(), best = null, second = 0;
    state.cls.students.forEach(function (s) {
      var f = fold(s.name), sc = 0.65 * sim(t, f) + 0.35 * sim(given, f.split(' ').pop());
      if (!best || sc > best.score) { second = best ? best.score : 0; best = { stt: s.stt, score: sc }; } else if (sc > second) second = sc;
    });
    if (!best) return null;
    best.sure = best.score >= 0.8 && best.score - second >= 0.1;
    best.maybe = !best.sure && best.score >= 0.62 && best.score - second >= 0.04;
    return best;
  }
  function decideWho(res, text) {        // kết hợp số báo danh đã tô với tên viết tay đọc được
    var m = matchName(text), sbd = res.stt, who = { text: text, by: sbd !== null ? 'sbd' : null };
    if (m && m.sure) {
      if (sbd === null) { res.stt = m.stt; who.by = 'ten'; }
      else if (sbd === m.stt) who.by = 'ca-hai';
      else { who.by = 'lech'; who.sbdStt = sbd; res.stt = m.stt; }
    } else if (m && m.maybe) {
      if (sbd === null) { res.stt = m.stt; who.by = 'ten-chua-chac'; }
      else if (sbd === m.stt) who.by = 'ca-hai';
      else who.by = 'lech-nhe';
    } else if (text && sbd !== null) who.by = 'lech-nhe';
    if (who.by === 'ca-hai') res.sbdNear = false;                                  // tên viết tay xác nhận đúng em này
    if (who.by === 'lech-nhe' && hasSbd() && !res.sbdNear) who.by = 'sbd';          // số báo danh có trong sổ điểm: tin số báo danh, tên đọc chưa rõ thì bỏ qua
    res.who = who;
  }
  function aiSave() {                        // kiểm tra khoá bằng cách hỏi danh sách model, rồi tìm model đang trả lời
    var key = $('aiKey').value.trim();
    if (!key && state.ai && state.ai.key) key = state.ai.key;
    if (key.length < 20) return toast('Hãy dán khoá API Gemini vào ô Khoá API.');
    $('aiState').textContent = 'Đang thử khoá…';
    aiList(key).then(function (models) {
      if (!models.length) throw new Error('khoá này không gọi được model Gemini Flash nào');
      state.ai = { key: key, models: models, model: models[0] }; $('aiKey').value = ''; persist(); renderAll();
      $('aiState').textContent = 'Khoá dùng được. Đang tìm model Gemini đang rảnh…';
      return aiWarm(true).then(function (m) {
        renderAi(); pairSync();
        toast(m ? 'Đã bật tự nhận tên, đang dùng model ' + m + '.' : 'Khoá đã lưu, nhưng lúc này các model Gemini đều đang bận. App sẽ tự thử lại khi chấm.', 6000);
      });
    }).catch(function (e) { renderAi(); toast('Chưa bật được: ' + e.message + '.', 6000); });
  }
  function claudeOn() {                       // lần hỏi đầu tiên phải bắt đầu từ một lần bấm: Claude hỏi người dùng có cho phép không
    if (!claudeAsk) return;
    $('claudeState').textContent = 'Đang hỏi thử Claude…';
    claudeAsk('Trả lời đúng một từ: OK', { modelTier: 'quick', cache: false }).then(function () {
      state.ai = Object.assign({}, state.ai || {}, { claude: true }); persist(); renderAll(); toast('Đã bật đọc tên bằng Claude cho phiếu không nhận ra số báo danh.', 5000);
    }, function (e) {
      renderAi(); toast(e && e.code === 'not_granted' ? 'Chưa bật được: thầy cô chưa cho phép app hỏi Claude.' : e && e.code === 'rate_limited' ? 'Chưa bật được: Claude báo đã hết lượt lúc này, thử lại sau.' : 'Chưa bật được: Claude chưa trả lời.', 6000);
    });
  }
  function claudeOff() { if (state.ai) { state.ai.claude = false; persist(); renderAll(); } }
  function renderAi() {
    var cc = $('claudeCard');
    if (cc) {
      cc.hidden = !claudeAsk || !!state.remote;
      if (!cc.hidden) {
        var onC = !!(state.ai && state.ai.claude);
        $('claudeState').textContent = !claudeImg ? 'Ở đây Claude chưa nhận ảnh từ app, nên chưa đọc tên được.' : onC ? 'Đang bật.' : 'Chưa bật.';
        $('btnClaudeOn').hidden = onC; $('btnClaudeOn').disabled = !claudeImg; $('btnClaudeOff').hidden = !onC;
      }
    }
    var card = $('aiCard'); if (!card) return;
    card.hidden = !AI_OK || !!state.remote; if (card.hidden) return;
    var on = !!(state.ai && state.ai.key);
    $('aiState').textContent = on ? 'Đang bật. Khoá đã lưu trên máy này. Model đang dùng: ' + (state.ai.model || AI_MODEL) + '.' : 'Chưa bật.';
    $('btnAiOff').disabled = !on; $('btnAiSave').textContent = on ? 'Thử lại khoá' : 'Lưu và thử khoá';
  }

  /* ---------- ghép hai máy ----------
     Máy nạp dữ liệu (thường là máy tính) mở một "phòng" với mã ghép ngẫu nhiên. Máy chụp (điện thoại) nối vào bằng mã đó.
     Hai máy nối trực tiếp với nhau qua WebRTC (thư viện PeerJS), kênh truyền được mã hoá. Máy chủ PeerJS chỉ dùng để hai máy tìm thấy nhau.
     Máy chụp nhận danh sách lớp, đáp án, thang điểm; chấm tại chỗ; gửi từng bài về máy nạp dữ liệu. File sổ điểm không rời máy nạp dữ liệu. */
  var CODE_CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function randCode(n) { var a = new Uint8Array(n), s = ''; crypto.getRandomValues(a); for (var i = 0; i < n; i++) s += CODE_CH[a[i] % 32]; return s; }
  function peerOpts() { return window.CTN_PEER || {}; }
  function deviceName() { return IOS ? 'iPhone hoặc iPad' : /Android/.test(navigator.userAgent) ? 'điện thoại Android' : 'máy tính'; }
  function kill(p) { try { if (p) p.destroy(); } catch (e) {} }

  // --- máy nạp dữ liệu ---
  /* Chỉ một cửa sổ của app trên mỗi máy được ghép máy. Trình duyệt cấp một "khoá" cho cửa sổ mở trước; cửa sổ mở sau biết mình là bản thứ hai.
     (Trình duyệt không hỗ trợ thì coi như chỉ có một cửa sổ.) */
  var dupWindow = false;
  function soleWindow() {
    return new Promise(function (ok) {
      try {
        if (!navigator.locks || !navigator.locks.request) return ok(true);
        var done = false; setTimeout(function () { if (!done) { done = true; ok(true); } }, 1500);
        navigator.locks.request('ctnb-app-window', { ifAvailable: true }, function (lock) {
          if (!done) { done = true; ok(!!lock); }
          return lock ? new Promise(function () {}) : undefined;      // giữ khoá cho tới khi đóng cửa sổ
        }).catch(function () {});
      } catch (e) { ok(true); }
    });
  }
  function pairStart() {
    if (!ready()) { toast('Máy này chưa ghép được: hãy nạp sổ điểm, chọn cột điểm và nạp đáp án ở đầu thẻ Thiết lập trước.', 6000); try { $('st1').scrollIntoView({ block: 'start' }); } catch (e) {} return; }
    if (dupWindow) return toast('App đang mở ở một cửa sổ khác trên máy này. Hãy ghép máy ở cửa sổ đó, hoặc đóng nó rồi tải lại trang này.', 8000);
    if (!state.pair) state.pair = { code: randCode(10), allowed: [] };
    state.pair.on = true; persist(); pairOpen(0); renderPair();
    try { $('pairCard').scrollIntoView({ block: 'start' }); } catch (e) {}
  }
  function pairStop() { kill(pair.peer); pair.peer = null; pair.conns = []; pair.status = 'off'; state.pair = null; persist(); renderPair(); }
  /* Máy tính giữ mã ghép trên máy chủ ghép. Khi mạng chập chờn hoặc trang bị tải lại, phiên cũ có thể chưa kịp nhả mã,
     và máy chủ từ chối phiên mới ("unavailable-id"). Vì vậy mỗi lần ghép có một khoá riêng (token), lưu cùng mã ghép:
     phiên mới mang đúng khoá đó được máy chủ nhận lại mã ngay. Nếu vẫn bị từ chối (bản app cũ không có khoá, hoặc một cửa sổ khác
     đang giữ mã) thì tự thử lại khoảng 2 phút rồi mới báo lỗi. */
  function pairOpen(tries) {
    kill(pair.peer); pair.conns = []; pair.status = 'opening'; lastSig = lastDone = '';
    if (!state.pair.token) { state.pair.token = randCode(24).toLowerCase(); persist(); }
    var opts = {}, po = peerOpts(); Object.keys(po).forEach(function (k) { opts[k] = po[k]; }); opts.token = state.pair.token;
    var p = pair.peer = new Peer('ctnb-' + state.pair.code, opts);
    // Khi máy chủ cho phiên mới nhận lại mã bằng khoá, nó không gửi tín hiệu "open" nữa: đường truyền đã thông mà không có lỗi thì coi như đã sẵn sàng.
    setTimeout(function () {
      if (pair.peer !== p || pair.status !== 'opening') return;
      var ws = p.socket && p.socket._socket;
      if (ws && ws.readyState === 1) { pair.status = 'on'; pair.wait = false; renderPair(); }
    }, 4000);
    p.on('open', function () { if (pair.peer === p) { pair.status = 'on'; pair.wait = false; renderPair(); } });
    p.on('connection', function (c) { if (pair.peer === p) hostConn(c); });
    p.on('disconnected', function () { if (pair.peer === p && !p.destroyed) setTimeout(function () { try { if (pair.peer === p && !p.destroyed) p.reconnect(); } catch (e) {} }, 2000); });
    p.on('error', function (e) {
      if (pair.peer !== p || e.type === 'peer-unavailable') return;
      if (e.type === 'unavailable-id' && tries < 40) { pair.wait = tries >= 3; renderPair(); setTimeout(function () { if (pair.peer === p && state.pair && state.pair.on) pairOpen(tries + 1); }, 3000); return; }
      if (pair.status === 'opening') { pair.status = 'error'; pair.err = e.type || ''; renderPair(); }
    });
    renderPair();
  }
  function othersSbd() {                 // số báo danh của các lớp khác (không kèm họ tên), để máy chụp báo được "phiếu của lớp khác"
    var out = [];
    if (isBook()) (state.books || []).forEach(function (b) { b.classes.forEach(function (k) {
      if (k.lop !== state.cls.lop) out.push({ lop: k.lop, sbd: k.parts[0].students.map(function (st) { return st.sbd; }).filter(function (x) { return !!x; }) });
    }); });
    return out;
  }
  function sidNow() { return state.cls ? state.cls.fileName + '|' + (state.cls.lop || '') + '|' + state.col + '|' + state.cls.students.length : ''; }
  function catalog() {                   // danh mục lớp trong các sổ điểm đã nạp (không kèm họ tên), xếp theo khối, để máy chụp chọn lớp chấm tiếp
    var col = colOf(), out = [];
    if (isBook()) khoiGroups(function (bk, k) {
      var done = 0; if (col) k.parts.forEach(function (pt) { pt.cols.forEach(function (o) { if ((o.kind === 'tn' || o.kind === 'mot') && o.name === col.label) done = o.filled; }); });
      return { b: bk.id, lop: k.lop, n: k.parts[0].students.length, done: done };
    }).forEach(function (g) { g.list.forEach(function (k) { k.g = g.title; k.t = g.tag; out.push(k); }); });
    return out;
  }
  function subjCat() { var o = {}; if (isBook()) khoiGroups(function () { return 0; }).forEach(function (g) { o[g.id] = g.subs; }); return o; }      // các môn chấm được của từng khối trong từng sổ điểm, để máy chụp chọn môn
  function cleanSubj(o) {
    var out = {}; if (!o || typeof o !== 'object') return out;
    Object.keys(o).slice(0, 24).forEach(function (k) { if (Array.isArray(o[k])) out[String(k).slice(0, 30)] = o[k].slice(0, 40).map(function (x) { return String(x).slice(0, 40); }).filter(Boolean); });
    return out;
  }
  function cleanKey(k) {                 // đáp án do máy chụp gửi sang: chỉ nhận đúng dạng
    if (!k || typeof k !== 'object' || !Array.isArray(k.codes) || !k.keys || typeof k.keys !== 'object') return null;
    var out = { codes: [], keys: {}, n1: 0, n2: 0, n3: 0, fileName: String(k.fileName || 'đáp án gửi từ điện thoại').slice(0, 80), at: Date.now() };
    k.codes.slice(0, 24).forEach(function (c) {
      c = String(c).slice(0, 8); var src = k.keys[c]; if (!/^\d{1,8}$/.test(c) || !src || typeof src !== 'object' || out.keys[c]) return;
      var e = { p1: [], p2: [], p3: [] };
      (Array.isArray(src.p1) ? src.p1 : []).slice(0, 40).forEach(function (a) { e.p1.push(/^[ABCD]$/.test(a) ? a : ''); });
      (Array.isArray(src.p2) ? src.p2 : []).slice(0, 8).forEach(function (row) { e.p2.push((Array.isArray(row) ? row : []).slice(0, 4).map(function (a) { return a === 'Đ' || a === 'S' ? a : ''; })); });
      (Array.isArray(src.p3) ? src.p3 : []).slice(0, 6).forEach(function (a) { e.p3.push(String(a == null ? '' : a).slice(0, 6)); });
      out.codes.push(c); out.keys[c] = e;
    });
    if (!out.codes.length) return null;
    var f = out.keys[out.codes[0]]; out.n1 = f.p1.length; out.n2 = f.p2.length; out.n3 = f.p3.length; return out;
  }
  var swBusy = false;
  function remoteSwitch(c, b, lop, mon) {     // máy chụp nhờ đổi lớp: ghi điểm lớp đang chấm vào file, cất ảnh, mở lớp mới đúng môn, không hỏi lại trên máy này
    var say = function (msg) { try { c.send({ t: 'note', msg: msg }); } catch (e) {} };
    var bk = bookOf(String(b)), kc = bk && bk.classes.filter(function (k) { return k.lop === String(lop); })[0];
    if (!kc) return say('Máy tính không có lớp này trong các sổ điểm đã nạp.');
    if (!isBook() || !colOf()) return say('Trên máy tính chưa chọn lớp và môn trong sổ điểm chung. Hãy chọn trên máy tính trước.');
    var keep = mon ? String(mon).slice(0, 40) : colOf().label, same = state.cls.bookId === bk.id;
    if (!kc.parts.some(function (pt) { return pt.cols.some(function (o) { return (o.kind === 'tn' || o.kind === 'mot') && o.name === keep; }); })) return say('Lớp ' + kc.lop + ' không có cột điểm môn ' + keep + ' trong sổ điểm.');
    if (same && state.cls.lop === kc.lop && colOf().label === keep) { lastSig = ''; pairSync(); return; }
    if (swBusy) return; swBusy = true;
    var open = function () {
      archiveCurrent().then(function (o) {
        if (o.full) say('Máy tính hết chỗ lưu ảnh: một số ảnh của lớp vừa chấm chưa được cất.');
        openClass(bk.id, kc.lop, keep, same, true); swBusy = false; $('toast').hidden = true; lastSig = ''; lastNeed = ''; pairSync();
      }, function () { swBusy = false; });
    };
    if (localCount() || pendingClears()) bookWrite().then(open, function (e) { swBusy = false; say('Máy tính chưa ghi được điểm vào file nên chưa chuyển lớp' + (e && e.message ? ': ' + e.message : '.')); });
    else open();
  }
  function setupMsg() {
    var col = colOf();
    return { t: 'setup', sid: sidNow(), lop: state.cls.lop, col: col ? col.label : '', classes: catalog(), subjects: subjCat(), book: state.cls.bookId || '',
      students: state.cls.students.map(function (s) { return { stt: s.stt, name: s.name, sbd: s.sbd || '' }; }), others: othersSbd(), key: state.key, pts: state.pts,
      ai: state.ai && state.ai.key ? { key: state.ai.key, model: state.ai.model, models: state.ai.models || [] } : null,
      done: Object.keys(state.results).map(Number) };
  }
  function cleanRes(x) {                 // chỉ nhận đúng các trường của một bài chấm
    var st = student(Number(x && x.stt)); if (!st) return null;
    function s(v, n) { return String(v == null ? '' : v).slice(0, n); }
    var r = { stt: st.stt, sbd: s(x.sbd, 12), made: s(x.made, 8), p1: [], p2: [], p3: [], flags: [], tl: (typeof x.tl === 'number' && x.tl >= 0 && x.tl <= 100) ? x.tl : null, t: Date.now(), from: 'phone' }, i, j;
    for (i = 0; i < 40; i++) r.p1.push(s(x.p1 && x.p1[i], 1));
    for (i = 0; i < 8; i++) { r.p2.push([]); for (j = 0; j < 4; j++) r.p2[i].push(s(x.p2 && x.p2[i] && x.p2[i][j], 1)); }
    for (i = 0; i < 6; i++) r.p3.push(s(x.p3 && x.p3[i], 6));
    (Array.isArray(x.flags) ? x.flags : []).slice(0, 200).forEach(function (f) { if (f && typeof f === 'object') r.flags.push({ part: s(f.part, 4), q: f.q | 0, sub: f.sub == null ? null : f.sub | 0, kind: s(f.kind, 8), which: f.which == null ? undefined : f.which | 0 }); });
    if (x.edited) r.edited = true;
    return r;
  }
  function hostConn(c) {
    c.on('data', function (m) {
      if (!m || typeof m !== 'object' || !state.pair || !state.pair.on) return;
      if (m.t === 'hello') {
        var dev = String(m.dev || '').slice(0, 32), admit = function () {
          if (!state.pair) return;
          var waitKey = !!(state.cls && state.col !== null && (!state.key || keyWarn()));      // đã chọn lớp, môn nhưng chưa có đáp án dùng được: máy chụp vẫn vào, và được báo để nạp hoặc xác nhận đáp án
          if (!ready() && !waitKey) return;
          c._ok = true; if (state.pair.allowed.indexOf(dev) < 0) { state.pair.allowed.push(dev); persist(); }
          if (pair.conns.indexOf(c) < 0) pair.conns.push(c);
          try { c.send(waitKey ? needMsg() : setupMsg()); } catch (e) {} renderPair();
        };
        if (dev && state.pair.allowed.indexOf(dev) >= 0) admit();
        else ask('Một ' + String(m.name || 'thiết bị').slice(0, 30) + ' muốn ghép để chấm' + (state.cls.lop ? ' lớp ' + state.cls.lop : '') + '. Máy đó sẽ nhận danh sách lớp và đáp án. Cho phép?', 'Cho phép')
          .then(function (y) { if (y) admit(); else { try { c.send({ t: 'denied' }); } catch (e) {} setTimeout(function () { try { c.close(); } catch (e) {} }, 400); } });
        return;
      }
      if (!c._ok) return;
      if ((m.t === 'result' || m.t === 'img') && m.sid && m.sid !== sidNow()) return;      // bài của lớp trước khi đổi: bỏ, không ghi nhầm sang lớp đang mở
      if (m.t === 'switch') return remoteSwitch(c, m.b, m.lop, typeof m.mon === 'string' ? m.mon : '');
      if (m.t === 'key') { var nk = cleanKey(m.key); if (!nk) { try { c.send({ t: 'note', msg: 'File đáp án gửi sang không đúng dạng.' }); } catch (e) {} return; } state.key = nk; state.keyFor = null; rememberKey(); persist(); renderAll(); repend(); lastSig = ''; lastNeed = ''; pairSync(); return; }
      if (m.t === 'keyok') { if (state.key && keyWarn()) keyConfirm(); else { lastSig = ''; lastNeed = ''; pairSync(); } return; }
      if (m.t === 'result') {
        var r = cleanRes(m.res); if (!r) return;
        tlFill(r);
        state.results[r.stt] = r; lastSaved = [r.stt].concat(lastSaved.filter(function (s) { return s !== r.stt; })).slice(0, 6);
        persist(); try { c.send({ t: 'ack', stt: r.stt }); } catch (e) {} renderAll();
      } else if (m.t === 'img') {
        var stt = Number(m.stt);
        if (student(stt) && typeof m.url === 'string' && m.url.indexOf('data:image/jpeg;base64,') === 0 && m.url.length < 900000) { imgs[stt] = m.url; idbDo('readwrite', function (st) { st.put(m.url, String(stt)); }); }
      } else if (m.t === 'delete') {
        var d = Number(m.stt);
        if (state.results[d] && state.results[d].from === 'phone') { delete state.results[d]; delete imgs[d]; idbDo('readwrite', function (st) { st.delete(String(d)); }); persist(); renderAll(); }
      }
    });
    c.on('close', function () { var i = pair.conns.indexOf(c); if (i >= 0) pair.conns.splice(i, 1); renderPair(); });
    c.on('error', function () {});
  }
  var lastSig = '', lastDone = '', lastNeed = '';
  function needMsg() {                  // báo máy chụp: lớp và môn đang mở chưa có đáp án, hoặc đáp án không nạp hôm nay (old) và chưa được xác nhận
    var cl = colOf(), kw = keyWarn(), old = state.key && kw ? { file: String(state.key.fileName || 'không rõ tên').slice(0, 80), day: state.key.at ? dayVN(state.key.at) : '', why: kw.kind, hint: kw.hint || '' } : null;
    return { t: 'needkey', lop: state.cls.lop, col: cl ? cl.label : '', classes: catalog(), subjects: subjCat(), book: state.cls.bookId || '', old: old };
  }
  /* Bản chạy bằng file exe trên máy tính: app được mở ở địa chỉ nội bộ http://127.0.0.1:…, điện thoại không vào được địa chỉ đó.
     Mã QR ghép máy vì vậy phải trỏ tới bản trên mạng; điện thoại mở bản trên mạng rồi ghép với máy tính như thường. */
  var PUBLIC_URL = 'https://vuanhducyb.github.io/cham-trac-nghiem-2/';
  function isLocalExe() { return location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost'); }
  function pairBase() { return isLocalExe() ? PUBLIC_URL : location.origin + location.pathname; }
  function pairCast(m) { pair.conns.forEach(function (c) { try { if (c.open) c.send(m); } catch (e) {} }); }
  function pairSync() {                 // báo cho các máy chụp khi thiết lập hoặc danh sách bài đã chấm thay đổi
    if (state.pair && state.pair.on && state.cls && state.col !== null && (!state.key || keyWarn())) {      // chưa có đáp án, hoặc đáp án không nạp hôm nay và chưa xác nhận: báo máy chụp
      var kw0 = keyWarn(), need = sidNow() + (kw0 ? '|' + kw0.kind : ''); if (need !== lastNeed) { lastNeed = need; lastSig = ''; pairCast(needMsg()); }
      return;
    }
    if (!state.pair || !state.pair.on || !ready()) return;
    lastNeed = '';
    var sm = setupMsg(), sig = JSON.stringify([sm.sid, sm.col, sm.pts, sm.key.keys, sm.ai && [sm.ai.key, sm.ai.models]]), dn = JSON.stringify(sm.done);
    if (sig !== lastSig) { lastSig = sig; lastDone = dn; pairCast(sm); }
    else if (dn !== lastDone) { lastDone = dn; pairCast({ t: 'done', done: sm.done }); }
  }

  // --- máy chụp phiếu ---
  function linkJoin(code) {
    code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 8) return toast('Mã ghép chưa đúng. Mã có 10 ký tự, hiện trên máy tính.');
    if (!CAN_PAIR) return toast('Máy này chưa ghép được: thiếu thư viện kết nối hoặc trình duyệt không hỗ trợ.');
    var go = function () {
      kill(pair.peer); pair.peer = null; pair.conns = []; state.pair = null;
      if (!state.dev) state.dev = randCode(16);
      state.remote = { code: code }; state.cls = null; state.key = null; state.col = null; state.tlImp = null; state.results = {}; state.pend = []; pimg = {}; fails = []; imgs = {}; lastSaved = [];
      idbClearImgs();
      persist(); renderAll(); setTab('setup'); linkOpen();
    };
    if (state.remote && state.remote.code === code) { linkOpen(); return; }
    if (localCount()) ask('Ghép với máy tính sẽ xoá lớp và các bài đang chấm trên máy này. Tiếp tục?', 'Ghép').then(function (y) { if (y) go(); });
    else go();
  }
  function linkStop() {
    var unsent = Object.keys(state.results).filter(function (k) { return !state.results[k].sent; }).length;
    var go = function () {
      clearTimeout(link.timer); kill(link.peer); link.peer = link.conn = null; link.status = 'off';
      state.remote = null; state.cls = null; state.key = null; state.col = null; state.tlImp = null; state.results = {}; state.pend = []; pimg = {}; fails = []; imgs = {}; lastSaved = [];
      idbClearImgs(); persist(); renderAll();
    };
    if (unsent) ask('Còn ' + unsent + ' bài chưa gửi về máy tính. Ngắt ghép sẽ mất các bài này. Vẫn ngắt?', 'Ngắt ghép').then(function (y) { if (y) go(); });
    else go();
  }
  /* link.why: vì sao chưa nối được, để báo đúng việc cần làm trên điện thoại.
     nohost = máy chủ ghép không thấy máy tính nào mang mã này (máy tính chưa mở app, chưa bật ghép, hoặc đã đổi mã);
     ice    = thấy máy tính nhưng hai máy không mở được đường nối trực tiếp (hai mạng khác nhau chặn nhau);
     net    = điện thoại không vào được máy chủ ghép. */
  function linkOpen() {
    clearTimeout(link.timer); clearTimeout(link.iceT); kill(link.peer); link.conn = null; link.status = 'connecting'; renderPair();
    var p = link.peer = new Peer('ctnb-p-' + randCode(12), peerOpts());
    p.on('open', function () {
      if (link.peer !== p || !state.remote) return;
      var c = link.conn = p.connect('ctnb-' + state.remote.code, { reliable: true });
      link.iceT = setTimeout(function () { if (link.conn === c && link.status === 'connecting') linkRetry('ice'); }, 14000);
      c.on('open', function () { if (link.conn !== c) return; clearTimeout(link.iceT); link.why = ''; link.status = 'waiting'; renderPair(); try { c.send({ t: 'hello', dev: state.dev, name: deviceName() }); } catch (e) {} });
      c.on('data', function (m) { if (link.conn === c) linkData(m); });
      c.on('close', function () { if (link.conn === c) linkRetry(); });
      c.on('error', function () { if (link.conn === c) linkRetry(); });
    });
    p.on('disconnected', function () { if (link.peer === p && !p.destroyed) setTimeout(function () { try { if (link.peer === p && !p.destroyed) p.reconnect(); } catch (e) {} }, 2000); });
    p.on('error', function (e) {
      if (link.peer !== p || link.status === 'on') return;
      var t = e && e.type; linkRetry(t === 'peer-unavailable' ? 'nohost' : (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed' ? 'net' : ''));
    });
  }
  function linkRetry(why) {
    if (!state.remote) return;
    clearTimeout(link.iceT); if (why) link.why = why;
    link.status = 'lost'; renderPair(); renderScan(); clearTimeout(link.timer);
    link.timer = setTimeout(function () { if (state.remote) linkOpen(); }, 4000);
  }
  function linkData(m) {
    if (!m || typeof m !== 'object' || !state.remote) return;
    if (m.t === 'setup') {
      var same = state.remote.sid === m.sid, r = state.remote, oldAi = r.ai;
      r.sid = m.sid; r.lop = m.lop; r.col = m.col; r.done = m.done || []; r.need = null; r.classes = cleanCat(m.classes); r.subjects = cleanSubj(m.subjects); r.book = String(m.book || '').slice(0, 24);
      if (!same) wipeWork(pendFor(Array.isArray(m.students) ? m.students : [])); r.ai = m.ai && m.ai.key ? { key: String(m.ai.key), model: String(m.ai.model || ''), models: Array.isArray(m.ai.models) ? m.ai.models.map(String).slice(0, 8) : [] } : null;
      if (r.ai && oldAi && oldAi.key === r.ai.key && oldAi.model && r.ai.models.indexOf(oldAi.model) >= 0) r.ai.model = oldAi.model;   // giữ model máy này đã dò thấy đang rảnh
      state.cls = { remote: true, fileName: '', b64: null, lop: m.lop, isXls: true, columns: [{ c: 0, label: m.col, group: '', filled: 0, hidden: false }],
        students: m.students.map(function (s) { return { r: -1, stt: s.stt, name: s.name, sbd: s.sbd ? String(s.sbd) : '' }; }),
        others: (Array.isArray(m.others) ? m.others : []).slice(0, 80).map(function (o) { return { lop: String(o && o.lop || '').slice(0, 12), sbd: (o && Array.isArray(o.sbd) ? o.sbd : []).slice(0, 200).map(function (x) { return String(x).slice(0, 12); }) }; }) };
      state.col = 0; state.key = m.key; state.pts = m.pts;
      link.status = 'on'; persist(); renderAll(); repend(); linkFlush(); if (r.ai) aiWarm(!same);
      if (!same && $('toast').textContent.indexOf('Đang nhờ máy tính') === 0) toast('Đang chấm lớp ' + m.lop + ' · ' + m.col + '.', 4000);
    } else if (m.t === 'needkey') {
      var rr = state.remote; rr.need = { lop: String(m.lop || '').slice(0, 12), col: String(m.col || '').slice(0, 30), old: m.old && typeof m.old === 'object' ? { file: String(m.old.file || '').slice(0, 80), day: String(m.old.day || '').slice(0, 10), why: m.old.why === 'grade' ? 'grade' : 'old', hint: String(m.old.hint || '').slice(0, 2) } : null }; rr.classes = cleanCat(m.classes); rr.subjects = cleanSubj(m.subjects); rr.book = String(m.book || '').slice(0, 24); rr.lop = rr.need.lop; rr.col = rr.need.col;
      link.status = 'on'; persist(); renderAll(); setTab('scan'); toast(rr.need.old ? (rr.need.old.why === 'grade' ? 'Đáp án trên máy tính có vẻ của khối khác: cần nạp đúng đáp án của lớp này.' : 'Đáp án trên máy tính không phải nạp hôm nay: cần thầy cô xác nhận hoặc nạp đáp án mới.') : 'Lớp ' + rr.need.lop + ' chưa có đáp án: cần nạp đáp án của khối này.', 6000);
    } else if (m.t === 'note') {
      toast(String(m.msg || '').slice(0, 200), 7000);
    } else if (m.t === 'ack') {
      var a = state.results[m.stt]; if (a) { a.sent = true; persist(); renderScan(); }
    } else if (m.t === 'done') {
      state.remote.done = m.done || [];
      Object.keys(state.results).forEach(function (k) {       // bài đã gửi mà máy tính không còn giữ: máy tính đã xoá
        if (state.results[k].sent && state.remote.done.indexOf(Number(k)) < 0) { delete state.results[k]; delete imgs[k]; idbDo('readwrite', function (st) { st.delete(String(k)); }); }
      });
      persist(); renderAll();
    } else if (m.t === 'denied') {
      clearTimeout(link.timer); kill(link.peer); link.peer = link.conn = null; link.status = 'off';
      state.remote = null; persist(); renderAll(); toast('Máy tính đã từ chối ghép.', 5000);
    }
  }
  function cleanCat(a) { return (Array.isArray(a) ? a : []).slice(0, 120).map(function (k) { return { b: String(k && k.b || '').slice(0, 24), g: String(k && k.g || '').slice(0, 24), t: String(k && k.t || '').slice(0, 12), lop: String(k && k.lop || '').slice(0, 12), n: (k && k.n) | 0, done: (k && k.done) | 0 }; }).filter(function (k) { return k.b && k.lop; }); }
  function linkSend(m) { if (state.remote && link.status === 'on' && link.conn && link.conn.open) { try { link.conn.send(m); } catch (e) {} } }
  function linkFlush() {                // gửi các bài chưa gửi (kèm ảnh phiếu) về máy nạp dữ liệu
    if (!state.remote) return;
    if (link.status !== 'on' || !link.conn || !link.conn.open) { renderScan(); return; }
    var c = link.conn;
    Object.keys(state.results).forEach(function (k) {
      var r = state.results[k]; if (r.sent) return;
      var sid = state.remote.sid;
      try { c.send({ t: 'result', res: r, sid: sid }); } catch (e) { return; }
      var push = function (u) { if (u && c.open) { try { c.send({ t: 'img', stt: r.stt, url: u, sid: sid }); } catch (e) {} } };
      if (imgs[k]) push(imgs[k]); else idbGet(String(k)).then(push);
    });
  }
  function renderPair() {
    var card = $('pairCard'); if (!card) return;
    card.hidden = !CAN_PAIR && !state.remote;
    if (card.hidden) return;
    var host = !!(state.pair && state.pair.on), rm = !!state.remote;
    $('pairIdle').hidden = $('pairNote').hidden = host || rm; $('pairHost').hidden = !host || rm; $('pairRemote').hidden = !rm;
    $('btnPairHost').disabled = false;
    var need = []; if (!state.cls) need.push('sổ điểm'); if (state.col === null) need.push('cột điểm'); if (!state.key) need.push('đáp án');
    if ($('pairNeed')) { $('pairNeed').hidden = !need.length || host || rm; $('pairNeed').textContent = 'Muốn hiện mã ghép, máy này cần nạp trước: ' + need.join(', ') + ' (các bước ở đầu thẻ Thiết lập).'; }
    if (host && !rm) {
      var code = state.pair.code, img = $('pairQr');
      if (img.getAttribute('data-code') !== code) { var q = window.qrcode(0, 'M'); q.addData(pairBase() + '#ghep=' + code); q.make(); img.src = q.createDataURL(6, 0); img.setAttribute('data-code', code); }
      $('pairCode').textContent = 'Mã ghép: ' + code.slice(0, 5) + ' ' + code.slice(5);
      var n = pair.conns.length;
      $('pairStatus').textContent = pair.status === 'opening' && pair.wait ? 'Đang chờ máy chủ ghép nhận lại mã (do mạng vừa chập chờn hoặc trang vừa tải lại). App tự thử lại, thường mất dưới một phút…'
        : pair.status === 'opening' ? 'Đang mở kết nối…'
        : pair.status === 'error' ? (pair.err === 'unavailable-id'
            ? 'Mã ghép này đang bị một cửa sổ khác của app giữ. Đóng các cửa sổ hoặc tab khác đang mở app trên máy này, rồi bấm Dừng ghép và bật ghép lại để lấy mã mới (điện thoại bấm Ngắt ghép rồi quét mã mới).'
            : 'Không mở được kết nối ghép' + (pair.err ? ' (' + pair.err + ')' : '') + '. Kiểm tra mạng, bấm Dừng ghép rồi thử lại.')
        : n ? 'Đã ghép ' + n + ' máy chụp. Bài chấm xong tự hiện ở thẻ Bảng điểm.' : 'Sẵn sàng. Chưa có máy nào ghép.';
    }
    if (rm) {
      var r = state.remote;
      $('linkInfo').textContent = state.cls ? 'Đang ghép với máy tính: ' + (r.lop ? 'lớp ' + r.lop + ' · ' : '') + 'cột ' + r.col + ' · ' + state.cls.students.length + ' học sinh' + (r.ai ? ' · tự nhận tên: bật' : '') : 'Đang ghép với máy tính bằng mã ' + r.code;
      var st = { on: ['good', 'Đã kết nối'], connecting: ['idle', 'Đang kết nối…'], waiting: ['warn', 'Chờ máy tính bấm Cho phép'], lost: ['warn', 'Mất kết nối, đang nối lại…'] }[link.status] || ['idle', 'Chưa kết nối'];
      $('linkPill').className = 'pill ' + st[0]; $('linkPill').textContent = st[1];
      if ($('linkWhy')) {
        var why = link.status === 'on' || link.status === 'waiting' ? '' : (link.why || ''), wt = '';
        if (why === 'nohost') wt = 'Không tìm thấy máy tính nào đang ghép bằng mã ' + r.code + '. Kiểm tra trên máy tính: app đang mở, đã nạp sổ điểm, đã chọn cột điểm, và mục "Ghép hai máy" đang bật (đang hiện mã QR). Nếu máy tính vừa chuyển sang bản khác của app (ví dụ bản chạy bằng file exe) hoặc đã bấm Dừng ghép thì mã đã đổi: bấm "Ngắt ghép" ở dưới rồi quét mã QR mới trên máy tính.';
        else if (why === 'ice') wt = 'Đã thấy máy tính nhưng hai máy không nối được với nhau qua mạng hiện tại. Thường do điện thoại dùng 4G/5G còn máy tính dùng Wi-Fi của trường. Cách xử lý: cho điện thoại và máy tính dùng chung một Wi-Fi, hoặc bật điểm phát sóng trên điện thoại rồi cho máy tính bắt mạng đó.';
        else if (why === 'net') wt = 'Điện thoại không vào được máy chủ ghép máy. Kiểm tra mạng của điện thoại; app sẽ tự nối lại.';
        $('linkWhy').hidden = !wt; $('linkWhy').textContent = wt;
      }
    }
  }

  /* ---------- khung chung ---------- */
  function setTab(t) {
    state.tab = t;
    ['setup', 'scan', 'table'].forEach(function (n) { $('tab-' + n).hidden = n !== t; $('t-' + n).setAttribute('aria-selected', String(n === t)); });
    $('main').scrollTop = 0; persist();
    if (t !== 'scan') checkUpdate();
  }
  function renderAll() {
    var col = colOf();
    $('ctx').textContent = state.cls ? [(state.cls.lop ? 'Lớp ' + state.cls.lop : 'Đã nạp lớp'), col ? col.label : null, doneCount() + '/' + state.cls.students.length].filter(Boolean).join(' · ') : state.remote ? 'Đang ghép với máy tính' : 'Chưa nạp lớp';
    renderSetup(); renderScan(); renderTable(); renderArch(); pairSync();
    ['btnNextCls', 'btnNextCls2'].forEach(function (id) { if ($(id)) $(id).hidden = !state.cls && !(state.remote && state.remote.need); });
    if ($('btnHome')) $('btnHome').hidden = !!state.remote || !state.cls;
  }
  function boot(data) {
    var saved = null;
    if (data && data.v === 1) saved = data;
    else { try { saved = JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) {} }
    state = (saved && saved.v === 1) ? saved : fresh();
    if (!state.pts) state.pts = fresh().pts; if (!state.results) state.results = {}; if (!state.pend) state.pend = []; if (!state.books) state.books = []; if (!state.arch) state.arch = {}; if (!state.keys) state.keys = {};
    [state.key].concat(Object.keys(state.keys).map(function (k) { return state.keys[k]; })).forEach(function (k) { if (k && !k.at) k.at = Date.now(); });
    renderAll(); setTab(state.tab || 'setup');
    idbOpen().then(function () { renderScan(); });      // ảnh của phiếu chờ xem lại nằm trong IndexedDB: mở xong mới vẽ được dải họ tên
    if ($('verNote')) $('verNote').textContent = (VERNAME ? 'Phiên bản app: ' + VERNAME : '') + (isLocalExe() ? ' · bản chạy trên máy tính (file exe). Điện thoại vẫn mở ' + PUBLIC_URL + ' để chụp và ghép.' : '');
    if (aiConf()) setTimeout(function () { aiWarm(); }, 800);
    setTimeout(checkUpdate, 1500);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { checkUpdate(); if (aiConf()) aiWarm(); } });
    if (CAN_PAIR) {
      var m = /^#ghep=([A-Za-z0-9]{8,16})$/.exec(location.hash || '');
      var hashCode = m ? m[1] : ''; if (m) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} }
      soleWindow().then(function (sole) {
        if (!sole) { dupWindow = true; if ($('dupNote')) $('dupNote').hidden = false; renderPair(); return; }
        if (hashCode) linkJoin(hashCode);
        else if (state.remote) linkOpen();
        else if (state.pair && state.pair.on && state.cls && state.col !== null) pairOpen(0);
      });
    }
  }

  $('fCls').addEventListener('change', function (e) { if (e.target.files.length) onClassFiles(e.target.files); e.target.value = ''; });
  $('btnBooksClear').addEventListener('click', booksClear);
  $('fKey').addEventListener('change', function (e) { if (e.target.files[0]) onKeyFile(e.target.files[0]); e.target.value = ''; });
  ['pt1', 'pt2', 'pt3', 'pt2mode'].forEach(function (id) { $(id).addEventListener('change', onPoints); });
  $('btnStart').addEventListener('click', function () { rememberKey(); persist(); setTab('scan'); });
  ['setup', 'scan', 'table'].forEach(function (n) { $('t-' + n).addEventListener('click', function () { setTab(n); }); });
  $('btnCam').addEventListener('click', function () { $('fCam').click(); });
  if ($('chkCont')) $('chkCont').addEventListener('change', function (e) { state.cont = !!e.target.checked; persist(); renderScan(); });
  if ($('btnLive')) {
    $('btnLive').addEventListener('click', liveStart);
    $('liveClose').addEventListener('click', liveStop);
    $('liveStill').addEventListener('click', function () { $('liveStill').hidden = true; if (live.card) live.stillOff = live.card.n; });      // thầy cô tự tắt ảnh: không tự hiện lại cho bài này
    $('liveCard').addEventListener('click', function () { if (live.card) liveZoom(live.card); });
    $('liveShot').addEventListener('click', function () { live.force = true; live.hold = false; live.lastRes = null; live.best = null; live.tries = 0; liveState('seen', 'Đang chụp…'); });
    document.addEventListener('visibilitychange', function () { if (document.hidden && live.on) liveStop(); });
  }
  $('btnPick').addEventListener('click', function () { $('fPick').click(); });
  $('btnTips').addEventListener('click', function () { $('tips').hidden = !$('tips').hidden; });
  $('fCam').addEventListener('change', function (e) { handleFiles(Array.prototype.slice.call(e.target.files), false); e.target.value = ''; });
  $('fPick').addEventListener('change', function (e) { handleFiles(Array.prototype.slice.call(e.target.files), true); e.target.value = ''; });
  $('rvStu').addEventListener('change', function (e) { if (e.target.value === '__all') { stuFill(true); return; } cur.res.stt = e.target.value === '' ? null : parseInt(e.target.value, 10); cur.res.sbdNear = false; if (cur.res.who) cur.res.who.by = 'tay'; updateReview(); });
  $('rvCode').addEventListener('change', function (e) { cur.res.made = e.target.value; updateReview(); });
  $('rvTl').addEventListener('input', function (e) { var v = num(e.target.value); cur.res.tl = e.target.value.trim() === '' ? null : (v === null || v < 0 ? cur.res.tl : v); updateReview(); });
  $('rvSaveNext').addEventListener('click', function () { saveReview(true); });
  $('rvSave').addEventListener('click', function () { saveReview(false); });
  $('rvDrop').addEventListener('click', dropReview);
  $('rvClose').addEventListener('click', closeReview);
  $('rvShot').addEventListener('click', function () { if (!cur || !cur.url) return; drawShot($('zoomCv'), cur.url, cur.res).then(function () { $('zoom').hidden = false; }); });
  $('zoomClose').addEventListener('click', function () { $('zoom').hidden = true; });
  $('btnSave').addEventListener('click', saveGradebook);
  $('btnDetail').addEventListener('click', saveDetail);
  if ($('btnPics')) $('btnPics').addEventListener('click', savePics);
  $('btnCopy').addEventListener('click', copyScores);
  ['btnNextCls', 'btnNextCls2'].forEach(function (id) { if ($(id)) $(id).addEventListener('click', clsOpen); });
  if ($('btnPendClear')) $('btnPendClear').addEventListener('click', pendClear);
  if ($('btnReset2')) $('btnReset2').addEventListener('click', resetResults);
  ['btnKeyOk', 'btnKeyOkS'].forEach(function (id) { if ($(id)) $(id).addEventListener('click', keyConfirm); });
  if ($('fKey3')) $('fKey3').addEventListener('change', function (e) { var f = e.target.files[0]; e.target.value = ''; if (f) onKeyFile(f); });
  if ($('btnKeyOk2')) $('btnKeyOk2').addEventListener('click', function () { linkSend({ t: 'keyok' }); toast('Đã báo máy tính dùng tiếp đáp án này.', 4000); });
  if ($('fKey2')) $('fKey2').addEventListener('change', function (e) {
    var f = e.target.files[0]; e.target.value = ''; if (!f) return;
    readFile(f).then(function (u8) { var k = XlsTool.readKey(u8); k.fileName = f.name; linkSend({ t: 'key', key: k }); toast('Đã gửi đáp án (' + k.codes.length + ' mã đề) về máy tính.', 5000); })
      .catch(function (er) { toast((er && er.message) || 'Không đọc được file đáp án.', 5000); });
  });
  ['btnHome', 'clsHome'].forEach(function (id) { if ($(id)) $(id).addEventListener('click', goHome); });
  if ($('clsClose')) $('clsClose').addEventListener('click', function () { $('clsPanel').hidden = true; });
  if ($('btnClaudeOn')) { $('btnClaudeOn').addEventListener('click', claudeOn); $('btnClaudeOff').addEventListener('click', claudeOff); }
  if ($('btnSeq')) {
    $('btnSeq').addEventListener('click', seqOpen); $('seqClose').addEventListener('click', seqClose);
    $('seqPrev').addEventListener('click', function () { seqGo(-1); }); $('seqNext').addEventListener('click', function () { seqGo(1); });
    $('seqRev').addEventListener('change', function () { state.seqRev = $('seqRev').checked; persist(); seqOpen(); });
    $('seqCv').addEventListener('click', function () { var it = seq2.list[seq2.i]; if (!it) return; imgOf(it.stt).then(function (u) { if (u) drawShot($('zoomCv'), u, state.results[it.stt]).then(function () { $('zoom').hidden = false; }); }); });
    document.addEventListener('keydown', function (e) { if ($('seq').hidden || !$('zoom').hidden) return; if (e.key === 'ArrowRight') seqGo(1); else if (e.key === 'ArrowLeft') seqGo(-1); else if (e.key === 'Escape') seqClose(); });
  }
  $('btnReset').addEventListener('click', resetResults);
  if ($('tlBox')) {
    $('btnTl').addEventListener('click', function () { if (!state.cls) return toast('Hãy nạp sổ điểm của lớp trước.'); $('fTl').click(); });
    $('fTl').addEventListener('change', function (e) { if (e.target.files[0]) tlLoad(e.target.files[0]); e.target.value = ''; });
    $('btnTlClear').addEventListener('click', function () { ask('Bỏ điểm tự luận đã nạp? Điểm trắc nghiệm vẫn giữ.', 'Bỏ điểm tự luận').then(function (y) { if (y) tlClear(false); }); });
    $('tlExam').addEventListener('change', function () { tlOpen($('tlExam').value, null); });
    $('tlCls').addEventListener('change', function () { tlOpen($('tlExam').value, $('tlCls').value); });
    $('btnTlApply').addEventListener('click', tlApply);
    $('tlClose').addEventListener('click', function () { $('tlPanel').hidden = true; tlData = null; });
  }
  if ($('aiCard')) {
    $('btnAiSave').addEventListener('click', aiSave);
    $('btnAiOff').addEventListener('click', function () { state.ai = null; $('aiKey').value = ''; persist(); renderAll(); toast('Đã tắt tự nhận tên và xoá khoá khỏi máy này.'); });
  }
  if ($('pairCard')) {
    $('btnPairHost').addEventListener('click', pairStart);
    $('btnPairStop').addEventListener('click', pairStop);
    $('btnPairJoin').addEventListener('click', function () { $('pairJoinBox').hidden = $('btnPairGo').hidden = false; $('pairCodeIn').focus(); });
    $('btnPairGo').addEventListener('click', function () { linkJoin($('pairCodeIn').value); });
    $('btnLinkStop').addEventListener('click', linkStop);
  }

  // Tự lấy bản mới: hỏi máy chủ bản index.html hiện hành (không dùng bản lưu tạm). Khác bản đang chạy thì tải lại trang,
  // nhưng chỉ khi vừa mở app hoặc đang không ở thẻ Chấm bài, để không làm mất phiếu đang chụp dở.
  var updAt = 0, updSeen = '', updTold = false;
  function checkUpdate() {
    if (window.claude || !VER || location.protocol !== 'https:') return;
    if (updSeen) return applyUpdate();
    if (Date.now() - updAt < 120000) return;
    updAt = Date.now();
    fetch(location.pathname, { cache: 'no-cache' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
      var m = /app\.js\?v=([0-9a-f]+)/.exec(t || ''), v = m && m[1];
      if (v && v !== VER) { updSeen = v; applyUpdate(); }
    }).catch(function () {});
  }
  function applyUpdate() {
    var tried = ''; try { tried = sessionStorage.getItem('ctnb.upd') || ''; } catch (e) {}
    if (tried === updSeen) return;                   // đã tải lại một lần cho bản này, không lặp
    var justOpened = Date.now() - bootAt < 6000;
    if (busy || cur || queue.length || naming || live.on || (state.tab === 'scan' && !justOpened)) { if (!updTold) { updTold = true; toast('App có bản mới. Tải lại trang để dùng bản mới.', 5000); } return; }
    try { sessionStorage.setItem('ctnb.upd', updSeen); } catch (e) {}
    location.reload();
  }

  // chạy độc lập qua https: đăng ký bộ nhớ đệm để mở được app khi mất mạng
  if (!window.claude && location.protocol === 'https:' && 'serviceWorker' in navigator) { try { navigator.serviceWorker.register('sw.js').catch(function () {}); } catch (e) {} }

  // giữ nguyên trạng thái khi trang được tải lại do có bản mới
  var hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(function () { return state; });
  if (hot && hot.ready) hot.ready(boot); else boot((hot && hot.data) || {});
})();
