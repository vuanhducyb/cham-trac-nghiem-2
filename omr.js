/* omr.js: đọc phiếu trả lời trắc nghiệm (mẫu THCS Yên Ninh, kiểu phiếu 2025) từ ảnh chụp.
   Không dùng thư viện ngoài, chạy được trong trình duyệt và Node.
   Toạ độ mẫu lấy trực tiếp từ file PDF gốc của phiếu, đơn vị point (1/72 inch), gốc ở góc trên trái. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OMR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TPL = {
    W: 595.276, H: 841.89, R: 4.25, bigSize: 14.43, smallSize: 7.22,
    // 8 ô vuông lớn: TL, TM, TR, ML, MM, MR, BL, BR
    big: [[65.7, 54.89], [393.64, 54.89], [557.69, 54.89], [65.7, 272.31], [397.71, 272.31], [557.69, 272.31], [65.7, 789.11], [557.69, 789.11]],
    // 23 ô vuông nhỏ quanh các phần
    small: [[498.75, 179.69], [498.75, 257.73], [196.07, 307.8], [311.85, 307.95], [427.63, 307.95], [196.22, 447.18], [311.85, 447.18], [427.63, 447.18], [196.07, 467.03], [311.7, 467.03], [427.48, 467.03], [196.07, 549.13], [311.7, 549.13], [427.48, 549.13], [163.44, 559.2], [237.72, 559.2], [385.68, 559.2], [459.65, 559.2], [163.44, 770.16], [237.72, 770.16], [311.55, 770.16], [385.82, 770.16], [459.65, 770.16]],
    rowsTop: [109.65, 125.22, 140.8, 156.42, 171.98, 187.61, 203.18, 218.82, 234.45, 250.01],   // chữ số 0..9
    sbdX: [410.12, 421.01, 431.91, 442.81, 453.26, 463.86, 474.64, 485.37],                        // 8 cột số báo danh
    madeX: [512.13, 522.95, 533.63, 544.16],                                                      // 4 cột mã đề
    p1X: [109.25, 132.46, 155.62, 178.33, 224.94, 248.09, 271.25, 294.1, 340.42, 363.57, 386.73, 409.66, 456.19, 479.35, 502.54, 525.21],
    p1Y: [327.12, 339.15, 351.08, 363.06, 375.08, 387.71, 399.74, 411.47, 423.52, 435.68],
    p2X: [109.01, 132.31, 156.0, 178.55, 225.24, 248.39, 271.49, 294.63, 340.57, 363.8, 387.48, 410.63, 456.8, 479.88, 503.03, 526.11],
    p2Y: [501.69, 513.64, 525.74, 537.69],
    p3X: [105.55, 121.34, 137.41, 153.37, 179.38, 195.29, 211.23, 227.19, 253.23, 269.13, 285.13, 301.05, 327.03, 343.65, 359.64, 375.6, 401.61, 417.49, 433.5, 449.5, 475.44, 491.38, 507.37, 523.41],
    p3Y: [634.31, 646.34, 658.97, 671.72, 683.7, 695.66, 708.29, 720.32, 732.95, 745.58],
    p3Minus: 609.05, p3Comma: 621.07,
    nameBox: [150, 98, 388, 264],     // vùng "Trường, Lớp, Họ và tên" để cắt ảnh chữ viết tay
    nameLine: [153.5, 180.5, 384.5, 214.5]   // riêng dòng "4. Họ và tên thí sinh" 
  };
  var MARKS = TPL.big.concat(TPL.small);
  var NBIG = TPL.big.length;

  /* ---------- ảnh xám, nhị phân, vùng liên thông ---------- */

  function grayFromRGBA(rgba, w, h) {
    var g = new Uint8Array(w * h);
    // Lấy kênh đỏ làm độ sáng: bút chì, mực đen, mực xanh đều tối ở kênh này, còn mực đỏ (nét chấm bài của giáo viên) nhạt hẳn đi.
    // Chỗ đỏ trội hơn hẳn xanh lục (chỉ có ở mực đỏ) được làm sáng thêm, nhiều nhất 1,5 lần: đủ xoá nét mực đỏ trên giấy trắng,
    // mà nét đỏ gạch đè lên ô tô chì vẫn còn tối, không làm ô đã tô bị "thủng".
    for (var i = 0, j = 0; i < g.length; i++, j += 4) {
      var r = rgba[j], x = r - ((rgba[j + 1] * 282) >> 8), v = r;
      if (x > 0) { v = r + 2 * x; var cap = r + (r >> 1); if (v > cap) v = cap; }
      g[i] = v > 255 ? 255 : v;
    }
    return g;
  }

  function integral(gray, w, h) {
    var W1 = w + 1, I = new Float64Array(W1 * (h + 1));
    for (var y = 0; y < h; y++) {
      var rs = 0, o = (y + 1) * W1, p = y * W1, gi = y * w;
      for (var x = 0; x < w; x++) { rs += gray[gi + x]; I[o + x + 1] = I[p + x + 1] + rs; }
    }
    return I;
  }
  function boxSum(I, W1, x0, y0, x1, y1) { return I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]; }

  // Điểm ảnh "tối" nếu tối hơn hẳn trung bình vùng lân cận: chịu được bóng đổ và ánh sáng không đều.
  function binarize(gray, w, h, I, rad, k) {
    var W1 = w + 1, bin = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      var y0 = y - rad < 0 ? 0 : y - rad, y1 = y + rad + 1 > h ? h : y + rad + 1;
      for (var x = 0; x < w; x++) {
        var x0 = x - rad < 0 ? 0 : x - rad, x1 = x + rad + 1 > w ? w : x + rad + 1;
        if (gray[y * w + x] * (x1 - x0) * (y1 - y0) < boxSum(I, W1, x0, y0, x1, y1) * k) bin[y * w + x] = 1;
      }
    }
    return bin;
  }

  // Tìm các khối tối đặc, gần vuông, đen rõ trên nền sáng (ứng viên ô định vị).
  function squareBlobs(gray, bin, w, h, I, minA, maxA) {
    var seen = new Uint8Array(w * h), stack = new Int32Array(w * h), out = [], W1 = w + 1;
    for (var s = 0; s < bin.length; s++) {
      if (!bin[s] || seen[s]) continue;
      var sp = 0, A = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sg = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[sp++] = s; seen[s] = 1;
      while (sp) {
        var i = stack[--sp], x = i % w, y = (i - x) / w;
        A++; sx += x; sy += y; sxx += x * x; syy += y * y; sg += gray[i];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (var dy = -1; dy <= 1; dy++) {
          var yy = y + dy; if (yy < 0 || yy >= h) continue;
          for (var dx = -1; dx <= 1; dx++) {
            var xx = x + dx; if (xx < 0 || xx >= w) continue;
            var j = yy * w + xx;
            if (bin[j] && !seen[j]) { seen[j] = 1; stack[sp++] = j; }
          }
        }
      }
      if (A < minA || A > maxA) continue;
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1, asp = bw / bh;
      if (asp < 0.45 || asp > 2.2 || A / (bw * bh) < 0.45) continue;
      var cx = sx / A, cy = sy / A;
      var c = 6 * ((sxx / A - cx * cx) + (syy / A - cy * cy)) / A;   // = 1 với hình vuông đặc, mọi góc xoay
      if (c < 0.8 || c > 1.5) continue;
      // tương phản: mực in đen trên giấy trắng thì tối hơn hẳn vùng bao quanh
      var mx = Math.round(bw * 0.6) + 2, my = Math.round(bh * 0.6) + 2;
      var X0 = Math.max(0, x0 - mx), Y0 = Math.max(0, y0 - my), X1 = Math.min(w, x1 + 1 + mx), Y1 = Math.min(h, y1 + 1 + my);
      var around = (boxSum(I, W1, X0, Y0, X1, Y1) - sg) / Math.max(1, (X1 - X0) * (Y1 - Y0) - A);
      if (sg / A > 0.62 * around) continue;
      out.push({ x: cx, y: cy, a: A });
    }
    return out;
  }

  /* ---------- phép chiếu phối cảnh ---------- */

  function solve(M, n) {           // M: n hàng, n+1 cột; khử Gauss có chọn trụ
    for (var c = 0; c < n; c++) {
      var p = c, r;
      for (r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      var t = M[c]; M[c] = M[p]; M[p] = t;
      for (r = 0; r < n; r++) {
        if (r === c) continue;
        var f = M[r][c] / M[c][c];
        if (f) for (var k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    var x = new Array(n);
    for (var i = 0; i < n; i++) x[i] = M[i][n] / M[i][i];
    return x;
  }

  // Bình phương tối thiểu: src (pt trên phiếu) -> dst (điểm ảnh). Trả về 8 hệ số.
  function fitH(src, dst, L) {
    var N = [], i, j, k;
    for (i = 0; i < 8; i++) { N.push([0, 0, 0, 0, 0, 0, 0, 0, 0]); }
    for (i = 0; i < src.length; i++) {
      var X = src[i][0] / 600, Y = src[i][1] / 600, x = dst[i][0] / L, y = dst[i][1] / L;
      var r1 = [X, Y, 1, 0, 0, 0, -x * X, -x * Y], r2 = [0, 0, 0, X, Y, 1, -y * X, -y * Y];
      for (j = 0; j < 8; j++) {
        for (k = 0; k < 8; k++) N[j][k] += r1[j] * r1[k] + r2[j] * r2[k];
        N[j][8] += r1[j] * x + r2[j] * y;
      }
    }
    var h = solve(N, 8);
    if (!h) return null;
    return [h[0] * L / 600, h[1] * L / 600, h[2] * L, h[3] * L / 600, h[4] * L / 600, h[5] * L, h[6] / 600, h[7] / 600];
  }
  function mapH(h, X, Y) {
    var d = h[6] * X + h[7] * Y + 1;
    return [(h[0] * X + h[1] * Y + h[2]) / d, (h[3] * X + h[4] * Y + h[5]) / d];
  }

  function nearest(blobs, x, y, aMin, aMax, tol) {
    var best = null, bd = tol * tol;
    for (var i = 0; i < blobs.length; i++) {
      var b = blobs[i]; if (b.a < aMin || b.a > aMax) continue;
      var d = (b.x - x) * (b.x - x) + (b.y - y) * (b.y - y);
      if (d < bd) { bd = d; best = b; }
    }
    return best ? { b: best, d: Math.sqrt(bd) } : null;
  }

  // Tìm 4 ô lớn ở 4 góc và hướng của phiếu (ảnh có thể xoay 90/180/270 độ).
  // Thử các bộ 4 khối, loại nhanh theo hình dạng tứ giác, rồi kiểm bằng 4 ô lớn còn lại và 23 ô nhỏ.
  function locate(blobs, w, h) {
    var L = Math.max(w, h), top = blobs.slice().sort(function (p, q) { return q.a - p.a; }).slice(0, 40);
    var B = TPL.big, corners = [B[0], B[2], B[7], B[6]], inner = [1, 3, 4, 5], best = null, n = top.length;
    var RATIO = (B[6][1] - B[0][1]) / (B[2][0] - B[0][0]);      // cạnh dài / cạnh ngắn = 1.49
    function len(p, q) { return Math.sqrt((p.x - q.x) * (p.x - q.x) + (p.y - q.y) * (p.y - q.y)); }
    for (var a = 0; a < n; a++) for (var b = a + 1; b < n; b++) for (var c = b + 1; c < n; c++) for (var d = c + 1; d < n; d++) {
      var q = [top[a], top[b], top[c], top[d]];
      if (q[0].a > q[3].a * 3.5) continue;                       // top đã xếp giảm dần theo diện tích
      var mx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, my = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      q.sort(function (p, r) { return Math.atan2(p.y - my, p.x - mx) - Math.atan2(r.y - my, r.x - mx); });   // theo chiều kim đồng hồ
      var area = 0, convex = true, i;
      for (i = 0; i < 4; i++) {
        var p0 = q[i], p1 = q[(i + 1) % 4], p2 = q[(i + 2) % 4];
        area += p0.x * p1.y - p1.x * p0.y;
        if ((p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x) <= 0) convex = false;
      }
      if (!convex || Math.abs(area) / 2 < 0.07 * w * h) continue;
      var s0 = len(q[0], q[1]), s1 = len(q[1], q[2]), s2 = len(q[2], q[3]), s3 = len(q[3], q[0]);
      if (Math.max(s0, s2) > 1.5 * Math.min(s0, s2) || Math.max(s1, s3) > 1.5 * Math.min(s1, s3)) continue;
      var r = (s1 + s3) / (s0 + s2), ks;
      if (r > RATIO / 1.35 && r < RATIO * 1.35) ks = [0, 2];             // q0-q1 là cạnh ngắn
      else if (1 / r > RATIO / 1.35 && 1 / r < RATIO * 1.35) ks = [1, 3];
      else continue;
      var am = (q[0].a + q[1].a + q[2].a + q[3].a) / 4, side = Math.sqrt(am);
      for (var ki = 0; ki < 2; ki++) {
        var k = ks[ki], dst = [0, 1, 2, 3].map(function (t) { var e = q[(k + t) % 4]; return [e.x, e.y]; });
        var H = fitH(corners, dst, L); if (!H) continue;
        var cnt = 0, err = 0, m, pt, hit;
        for (m = 0; m < inner.length; m++) {
          pt = mapH(H, B[inner[m]][0], B[inner[m]][1]);
          hit = nearest(blobs, pt[0], pt[1], am * 0.35, am * 2.8, 1.1 * side);        // giấy cong: ô giữa có thể lệch gần một ô so với vị trí tính từ 4 góc
          if (hit) { cnt++; err += hit.d; }
        }
        if (cnt < 3) continue;
        var small = 0;
        for (m = 0; m < TPL.small.length; m++) {
          pt = mapH(H, TPL.small[m][0], TPL.small[m][1]);
          hit = nearest(blobs, pt[0], pt[1], am * 0.08, am * 0.75, 0.7 * side);
          if (hit) { small++; err += hit.d; }
        }
        var score = cnt * 4 + small - err / (side * 10);
        if (small >= 6 && (!best || score > best.score)) best = { H: H, cnt: cnt, small: small, err: err, am: am, score: score };
      }
    }
    return best;
  }

  /* ---------- nắn phiếu về dạng chuẩn ---------- */

  function rectify(gray, w, h, H, res, S) {
    var rw = Math.round(TPL.W * S), rh = Math.round(TPL.H * S), out = new Uint8Array(rw * rh);
    // lưới hiệu chỉnh (giấy cong, méo ống kính): nội suy sai lệch đo được tại các ô định vị
    var G = 20, gw = Math.ceil(TPL.W / G) + 1, gh = Math.ceil(TPL.H / G) + 1, gx = new Float32Array(gw * gh), gy = new Float32Array(gw * gh);
    for (var j = 0; j < gh; j++) for (var i = 0; i < gw; i++) {
      var sw = 0, sx = 0, sy = 0;
      for (var m = 0; m < res.length; m++) {
        var dx = res[m].X - i * G, dy = res[m].Y - j * G, wt = 1 / ((dx * dx + dy * dy + 36) * (dx * dx + dy * dy + 36));
        sw += wt; sx += wt * res[m].rx; sy += wt * res[m].ry;
      }
      gx[j * gw + i] = sw ? sx / sw : 0; gy[j * gw + i] = sw ? sy / sw : 0;
    }
    for (var v = 0; v < rh; v++) {
      var Y = (v + 0.5) / S, fy = Y / G, j0 = Math.min(gh - 2, fy | 0), ty = fy - j0;
      var a = H[1] * Y + H[2], b = H[4] * Y + H[5], c = H[7] * Y + 1, o = v * rw;
      for (var u = 0; u < rw; u++) {
        var X = (u + 0.5) / S, fx = X / G, i0 = Math.min(gw - 2, fx | 0), tx = fx - i0, g0 = j0 * gw + i0, g1 = g0 + gw;
        var cx = (gx[g0] * (1 - tx) + gx[g0 + 1] * tx) * (1 - ty) + (gx[g1] * (1 - tx) + gx[g1 + 1] * tx) * ty;
        var cy = (gy[g0] * (1 - tx) + gy[g0 + 1] * tx) * (1 - ty) + (gy[g1] * (1 - tx) + gy[g1 + 1] * tx) * ty;
        var den = H[6] * X + c, x = (H[0] * X + a) / den + cx, y = (H[3] * X + b) / den + cy;
        var xi = Math.floor(x), yi = Math.floor(y);
        if (xi < 0 || yi < 0 || xi >= w - 1 || yi >= h - 1) { out[o + u] = 255; continue; }
        var ax = x - xi, ay = y - yi, p = yi * w + xi;
        out[o + u] = (gray[p] * (1 - ax) + gray[p + 1] * ax) * (1 - ay) + (gray[p + w] * (1 - ax) + gray[p + w + 1] * ax) * ay;
      }
    }
    return { data: out, w: rw, h: rh };
  }

  // Làm phẳng ánh sáng: chia cho mức trắng của giấy ước lượng theo từng ô nhỏ. Kết quả: 255 = giấy trắng, 0 = đen.
  function flatten(img) {
    var w = img.w, h = img.h, d = img.data, T = 32, tw = Math.ceil(w / T), th = Math.ceil(h / T), white = new Float32Array(tw * th), hist = new Uint32Array(256), i, j;
    for (j = 0; j < th; j++) for (i = 0; i < tw; i++) {
      hist.fill(0); var n = 0;
      for (var y = j * T; y < Math.min(h, j * T + T); y++) for (var x = i * T; x < Math.min(w, i * T + T); x++) { hist[d[y * w + x]]++; n++; }
      var need = n * 0.12, acc = 0, g = 255;
      for (; g > 0; g--) { acc += hist[g]; if (acc >= need) break; }
      white[j * tw + i] = Math.max(g, 40);
    }
    var mx = new Float32Array(tw * th), sm = new Float32Array(tw * th);
    function around(src, dst, fn) {
      for (var j = 0; j < th; j++) for (var i = 0; i < tw; i++) {
        var vals = [];
        for (var b = -1; b <= 1; b++) for (var a = -1; a <= 1; a++) { var ii = i + a, jj = j + b; if (ii >= 0 && jj >= 0 && ii < tw && jj < th) vals.push(src[jj * tw + ii]); }
        dst[j * tw + i] = fn(vals);
      }
    }
    around(white, mx, function (v) { v.sort(function (a, b) { return a - b; }); return v[Math.min(v.length - 1, Math.round(v.length * 0.7))]; });
    around(mx, sm, function (v) { var s = 0; for (var k = 0; k < v.length; k++) s += v[k]; return s / v.length; });
    var out = new Uint8Array(w * h);
    for (var yy = 0; yy < h; yy++) {
      var fy = (yy + 0.5) / T - 0.5, j0 = Math.max(0, Math.min(th - 2, Math.floor(fy))), ty = Math.max(0, Math.min(1, fy - j0));
      if (th < 2) { j0 = 0; ty = 0; }
      for (var xx = 0; xx < w; xx++) {
        var fx = (xx + 0.5) / T - 0.5, i0 = Math.max(0, Math.min(tw - 2, Math.floor(fx))), tx = Math.max(0, Math.min(1, fx - i0));
        var p = j0 * tw + i0, q = Math.min(th - 1, j0 + 1) * tw + i0;
        var wv = (sm[p] * (1 - tx) + sm[p + 1] * tx) * (1 - ty) + (sm[q] * (1 - tx) + sm[q + 1] * tx) * ty;
        var val = d[yy * w + xx] * 255 / wv;
        out[yy * w + xx] = val > 255 ? 255 : val;
      }
    }
    return { data: out, w: w, h: h };
  }

  /* ---------- đo độ đậm từng ô tròn ---------- */

  function Sampler(img, S) {
    var d = img.data, w = img.w, h = img.h, r = TPL.R * S, disc = [], ring = [], outer = [], rr = 0.55 * r, k;
    for (var y = -Math.ceil(rr); y <= Math.ceil(rr); y++) for (var x = -Math.ceil(rr); x <= Math.ceil(rr); x++) if (x * x + y * y <= rr * rr) disc.push([x, y]);
    for (k = 0; k < 16; k++) { var t = k * Math.PI / 8; ring.push([Math.cos(t) * r, Math.sin(t) * r]); outer.push([Math.cos(t) * r * 1.5, Math.sin(t) * r * 1.5]); }
    function at(x, y) { x = Math.round(x); y = Math.round(y); return (x < 0 || y < 0 || x >= w || y >= h) ? 0 : 255 - d[y * w + x]; }
    // phần trong của ô (chưa chạm viền in sẵn), chia 8 múi quanh tâm để biết ô có được tô kín mọi phía không
    var cr = 0.72 * r, core = 0.3 * r, cov = [], nSec = [0, 0, 0, 0, 0, 0, 0, 0];
    for (var cy0 = -Math.ceil(cr); cy0 <= Math.ceil(cr); cy0++) for (var cx0 = -Math.ceil(cr); cx0 <= Math.ceil(cr); cx0++) {
      var q2 = cx0 * cx0 + cy0 * cy0; if (q2 > cr * cr) continue;
      var sec = q2 < core * core ? -1 : Math.min(7, Math.floor((Math.atan2(cy0, cx0) + Math.PI) / (Math.PI / 4)));
      cov.push([cx0, cy0, sec]); if (sec >= 0) nSec[sec]++;
    }
    // các điểm kề nhau trong lòng ô, dùng để lấp khe hở nhỏ giữa các nét tô (học sinh tô bút chì thường để lại khe trắng mảnh)
    var gw = 2 * Math.ceil(cr) + 1, gidx = new Int16Array(gw * gw).fill(-1), nbr = [], msk = new Uint8Array(cov.length), dil = new Uint8Array(cov.length);
    cov.forEach(function (c, i) { gidx[(c[1] + Math.ceil(cr)) * gw + c[0] + Math.ceil(cr)] = i; });
    cov.forEach(function (c) {
      var l = [];
      for (var b = -1; b <= 1; b++) for (var a = -1; a <= 1; a++) { if (!a && !b) continue; var gx2 = c[0] + a + Math.ceil(cr), gy2 = c[1] + b + Math.ceil(cr); if (gx2 < 0 || gy2 < 0 || gx2 >= gw || gy2 >= gw) continue; var j = gidx[gy2 * gw + gx2]; if (j >= 0) l.push(j); }
      nbr.push(l);
    });
    // Mức trắng của giấy ngay quanh ô (trung vị trên hai vòng ngoài viền in sẵn). Độ đậm của ô tính so với mức này,
    // nên ô nằm trong bóng đổ, kể cả sát mép bóng, không bị coi là có nét tô.
    var wr = [], wv = new Float32Array(32), dkv = new Uint8Array(cov.length);
    for (k = 0; k < 16; k++) { var a1 = k * Math.PI / 8, a2 = a1 + Math.PI / 16; wr.push([Math.cos(a1) * r * 1.35, Math.sin(a1) * r * 1.35]); wr.push([Math.cos(a2) * r * 1.55, Math.sin(a2) * r * 1.55]); }
    function white(cx, cy) {
      for (var i = 0; i < 32; i++) wv[i] = 255 - at(cx + wr[i][0], cy + wr[i][1]);
      var v = Array.prototype.slice.call(wv).sort(function (a, b) { return a - b; });
      return Math.max(140, (v[15] + v[16]) / 2);
    }
    // Tâm thật của ô: dò quanh vị trí dự đoán chỗ mà vòng viền in sẵn (bán kính R) tối nhất và ngay ngoài viền (1,3R) sáng nhất.
    // Giấy cong làm vị trí dự đoán lệch tới 1-2 pt; đo độ phủ tại tâm lệch thì ô tô kín cũng bị hụt một phía.
    var near = [], mxs = Math.max(2, Math.round(0.42 * r));
    for (k = 0; k < 16; k++) { var tn = k * Math.PI / 8 + Math.PI / 16; near.push([Math.cos(tn) * r * 1.3, Math.sin(tn) * r * 1.3]); }
    function ringAt(x, y) { var sc = 0; for (var i = 0; i < 16; i++) sc += at(x + ring[i][0], y + ring[i][1]) - at(x + near[i][0], y + near[i][1]); return sc; }
    function center(cx, cy) {
      var best = ringAt(cx, cy), bx = 0, by = 0;
      for (var dy = -mxs; dy <= mxs; dy++) for (var dx = -mxs; dx <= mxs; dx++) {
        if ((!dx && !dy) || dx * dx + dy * dy > mxs * mxs) continue;
        var sc = ringAt(cx + dx, cy + dy) - 6 * Math.sqrt(dx * dx + dy * dy);
        if (sc > best) { best = sc; bx = dx; by = dy; }
      }
      return [cx + bx, cy + by];
    }
    return {
      white: white, center: center,
      // độ đậm trung bình của phần giữa ô, so với giấy quanh ô có mức trắng W
      fillRel: function (cx, cy, W) { var s = 0; for (var i = 0; i < disc.length; i++) { var dk = 1 - (255 - at(cx + disc[i][0], cy + disc[i][1])) / W; if (dk > 0) s += dk; } return s / disc.length; },
      // độ phủ: [phần diện tích trong ô có nét tô, phần được tô của múi ít nét tô nhất]
      cover: function (cx, cy, tp, W) {
        // Một điểm được coi là có nét tô khi đậm ít nhất bằng nửa phần đậm nhất của chính ô đó (và không dưới ngưỡng chung tp).
        // Nhờ vậy viền mờ quanh một nét bút không bị tính thành diện tích tô, còn ô tô kín thì cả ô đều đạt.
        var i, n = 0, cs = [0, 0, 0, 0, 0, 0, 0, 0], mn = 1, m = cov.length, hist = new Uint16Array(256), acc = 0, top = 255;
        W = W || 255;
        for (i = 0; i < m; i++) { var dk = Math.round(255 * (1 - (255 - at(cx + cov[i][0], cy + cov[i][1])) / W)); dk = dk < 0 ? 0 : dk > 255 ? 255 : dk; dkv[i] = dk; hist[dk]++; }
        for (; top > 0; top--) { acc += hist[top]; if (acc >= m * 0.1) break; }
        var t = Math.max(tp * 255, 0.5 * top);
        // nét tô: điểm đủ đậm; rồi lấp các khe trắng rộng không quá 2 điểm ảnh nằm giữa các nét tô (nở ra 1 điểm, co lại 1 điểm).
        // Một nét gạch đơn hay dấu tích không rộng thêm vì bước này, nên vẫn chỉ phủ một dải hẹp.
        var k2, l2, on;
        for (i = 0; i < m; i++) msk[i] = dkv[i] >= t ? 1 : 0;
        for (i = 0; i < m; i++) { on = msk[i]; l2 = nbr[i]; for (k2 = 0; !on && k2 < l2.length; k2++) on = msk[l2[k2]]; dil[i] = on; }
        for (i = 0; i < m; i++) { on = dil[i]; l2 = nbr[i]; for (k2 = 0; on && k2 < l2.length; k2++) on = dil[l2[k2]]; if (on || msk[i]) { n++; if (cov[i][2] >= 0) cs[cov[i][2]]++; } }
        for (i = 0; i < 8; i++) if (nSec[i] && cs[i] / nSec[i] < mn) mn = cs[i] / nSec[i];
        return [n / cov.length, mn];
      },
      fill: function (cx, cy) { var s = 0; for (var i = 0; i < disc.length; i++) s += at(cx + disc[i][0], cy + disc[i][1]); return s / (disc.length * 255); },
      // điểm khớp vòng tròn in sẵn: viền tối, ngay ngoài viền sáng
      ringScore: function (pts, dx, dy) {
        var s = 0;
        for (var i = 0; i < pts.length; i++) for (var k = 0; k < 16; k++)
          s += at(pts[i][0] + dx + ring[k][0], pts[i][1] + dy + ring[k][1]) - at(pts[i][0] + dx + outer[k][0], pts[i][1] + dy + outer[k][1]);
        return s / (pts.length * 16 * 255);
      }
    };
  }

  // Chỉnh vị trí cả cụm ô theo vòng tròn in sẵn (bù sai lệch nhỏ còn lại sau khi nắn).
  function snapBlock(sm, pts, maxShift) {
    var base = sm.ringScore(pts, 0, 0), best = base, bx = 0, by = 0;
    for (var dy = -maxShift; dy <= maxShift; dy++) for (var dx = -maxShift; dx <= maxShift; dx++) {
      if (!dx && !dy) continue;
      var s = sm.ringScore(pts, dx, dy) - 0.002 * Math.sqrt(dx * dx + dy * dy);
      if (s > best) { best = s; bx = dx; by = dy; }
    }
    if (best < base + 0.015) return [0, 0];
    return [bx, by];
  }

  /* ---------- quyết định ô nào được tô ---------- */

  // q[i]: 2 = ô được tô (nét tô phủ phần lớn lòng ô, kể cả tô bút chì còn khe trắng nhỏ);
  //       1 = nét tô chỉ phủ khoảng nửa ô: vẫn tính là đã tô, nhưng báo lại (partial) để giáo viên xem;
  //       0 = vết mực, nét gạch, dấu tích, chấm nhỏ đi ngang qua ô: không tính.
  function pick(raw, T, Tlow, q) {
    var ds = raw, i0 = -1, m = -1, s = -1, i, r;
    if (q) ds = raw.map(function (v, k) { return q[k] ? v : 0; });
    var i1 = -1;
    for (i = 0; i < ds.length; i++) { if (ds[i] > m) { s = m; i1 = i0; m = ds[i]; i0 = i; } else if (ds[i] > s) { s = ds[i]; i1 = i; } }
    if (m >= T) {
      var multi = [];
      for (i = 0; i < ds.length; i++) if (ds[i] >= T && ds[i] >= 0.6 * m) multi.push(i);
      // ô thứ hai nhạt hơn hẳn: dưới ngưỡng tô thì chỉ là vết tẩy (erased, ghi chú); từ ngưỡng tô trở lên thì có thể là tô hai ô (second, giáo viên phải xem)
      r = multi.length > 1 ? { i: -2, flag: 'multi', which: multi } : { i: i0, flag: s >= T ? 'second' : (s >= Tlow ? 'erased' : null) };
      if (r.flag === 'second') r.second = i1;
    } else if (m >= Tlow && m - s >= 0.07) r = { i: i0, flag: 'faint' };
    else r = { i: -1, flag: null };
    if (q && r.i >= 0 && q[r.i] === 1) r.partial = r.i;
    return r;
  }

  /* ---------- hàm chính ---------- */

  function fail(code, msg) { return { ok: false, code: code, error: msg }; }

  function process(gray, w, h, opt) {
    opt = opt || {};
    var S = opt.scale || 2.5, L = Math.max(w, h);
    var I = integral(gray, w, h);
    var bin = binarize(gray, w, h, I, Math.max(12, Math.round(L / 40)), 0.72);
    var blobs = squareBlobs(gray, bin, w, h, I, 1.0e-5 * L * L, 9e-4 * L * L);
    if (blobs.length < 4) return fail('no_marks', 'Không thấy các ô đen định vị. Hãy chụp trọn tờ phiếu, đủ sáng.');
    var loc = locate(blobs, w, h);
    if (!loc) return fail('no_sheet', 'Không nhận ra phiếu. Cần thấy rõ 4 ô đen ở 4 góc và chụp trọn tờ phiếu.');

    // Khớp 31 ô định vị theo hai bước để chịu được giấy cong, vênh:
    // (1) 8 ô lớn (dễ nhận, khó nhầm) với khoảng dò rộng, tính lại phép chiếu và đo độ lệch tại từng ô lớn;
    // (2) dùng độ lệch đó để đoán vị trí 23 ô nhỏ rồi mới dò, nhờ vậy khoảng dò hẹp, không bắt nhầm sang ô tô của học sinh.
    var H = loc.H, am = loc.am, side = Math.sqrt(am), pairs = [], i, m;
    function lean(list, X, Y) {            // độ lệch nội suy từ các ô đã khớp (cùng công thức với bước nắn ảnh)
      var sw = 0, sx = 0, sy = 0;
      for (var t = 0; t < list.length; t++) { var dx = list[t].X - X, dy = list[t].Y - Y, q = dx * dx + dy * dy + 36, wt = 1 / (q * q); sw += wt; sx += wt * list[t].rx; sy += wt * list[t].ry; }
      return sw ? [sx / sw, sy / sw] : [0, 0];
    }
    function withRes(list) { return list.map(function (q) { var pr = mapH(H, q.X, q.Y); return { X: q.X, Y: q.Y, x: q.x, y: q.y, big: q.big, rx: q.x - pr[0], ry: q.y - pr[1] }; }); }
    var bigs = [];
    for (i = 0; i < NBIG; i++) {
      var pb = mapH(H, MARKS[i][0], MARKS[i][1]), hb = nearest(blobs, pb[0], pb[1], am * 0.35, am * 2.8, 1.1 * side);
      if (hb) bigs.push({ X: MARKS[i][0], Y: MARKS[i][1], x: hb.b.x, y: hb.b.y, big: true });
    }
    if (bigs.length >= 6) { var Hb = fitH(bigs.map(function (q) { return [q.X, q.Y]; }), bigs.map(function (q) { return [q.x, q.y]; }), L); if (Hb) H = Hb; }
    var bigRes = withRes(bigs);
    for (var pass = 0; pass < 2; pass++) {
      var known = pass ? withRes(pairs) : bigRes; pairs = [];
      for (i = 0; i < MARKS.length; i++) {
        var big = i < NBIG, ex = big ? am : am / 4, p = mapH(H, MARKS[i][0], MARKS[i][1]), ln = lean(known, MARKS[i][0], MARKS[i][1]);
        var hit = nearest(blobs, p[0] + ln[0], p[1] + ln[1], big ? am * 0.35 : ex * 0.3, big ? am * 2.8 : ex * 3, (pass ? 0.45 : 0.6) * side);
        if (hit) pairs.push({ X: MARKS[i][0], Y: MARKS[i][1], x: hit.b.x, y: hit.b.y, big: big });
      }
      if (pairs.length < 10) return fail('few_marks', 'Phiếu bị che hoặc mờ: chỉ thấy ' + pairs.length + '/31 ô định vị. Hãy chụp lại.');
      var H2 = fitH(pairs.map(function (q) { return [q.X, q.Y]; }), pairs.map(function (q) { return [q.x, q.y]; }), L);
      if (H2) H = H2;
    }
    var res = [], scale = side / TPL.bigSize, worst = 0;
    for (i = 0; i < pairs.length; i++) {
      var pr = mapH(H, pairs[i].X, pairs[i].Y), rx = pairs[i].x - pr[0], ry = pairs[i].y - pr[1], e = Math.sqrt(rx * rx + ry * ry) / scale;
      if (e > 14) continue;                    // khớp nhầm (giấy cong thật thì lệch cũng không quá cỡ này)
      if (e > worst) worst = e;
      res.push({ X: pairs[i].X, Y: pairs[i].Y, rx: rx, ry: ry });
    }

    var rect = flatten(rectify(gray, w, h, H, res, S));
    var sm = Sampler(rect, S);
    function P(x, y) { return [x * S, y * S]; }

    // dựng các cụm ô
    var c, r, q, blocks = [], sbdPts = [], madePts = [];
    for (c = 0; c < 8; c++) { sbdPts.push([]); for (r = 0; r < 10; r++) sbdPts[c].push(P(TPL.sbdX[c], TPL.rowsTop[r])); }
    for (c = 0; c < 4; c++) { madePts.push([]); for (r = 0; r < 10; r++) madePts[c].push(P(TPL.madeX[c], TPL.rowsTop[r])); }
    blocks.push([].concat.apply([], sbdPts)); blocks.push([].concat.apply([], madePts));
    var p1Pts = [], p2Pts = [], p3Pts = [];
    for (q = 0; q < 40; q++) { var bk = (q / 10) | 0, row = q % 10; p1Pts.push([0, 1, 2, 3].map(function (a) { return P(TPL.p1X[bk * 4 + a], TPL.p1Y[row]); })); }
    for (c = 0; c < 4; c++) blocks.push([].concat.apply([], p1Pts.slice(c * 10, c * 10 + 10)));
    for (q = 0; q < 8; q++) { p2Pts.push([]); for (r = 0; r < 4; r++) p2Pts[q].push([P(TPL.p2X[q * 2], TPL.p2Y[r]), P(TPL.p2X[q * 2 + 1], TPL.p2Y[r])]); }
    for (c = 0; c < 4; c++) blocks.push([].concat.apply([], [].concat.apply([], p2Pts.slice(c * 2, c * 2 + 2))));
    for (q = 0; q < 6; q++) {          // mỗi câu 4 cột; mỗi cột: [dấu trừ hoặc dấu phẩy nếu có] + 10 chữ số
      var cols = [];
      for (c = 0; c < 4; c++) {
        var x = TPL.p3X[q * 4 + c], col = { sym: null, pts: [] };
        if (c === 0) { col.sym = '-'; col.pts.push(P(x, TPL.p3Minus)); }
        if (c === 1 || c === 2) { col.sym = ','; col.pts.push(P(x, TPL.p3Comma)); }
        for (r = 0; r < 10; r++) col.pts.push(P(x, TPL.p3Y[r]));
        cols.push(col);
      }
      p3Pts.push(cols);
      blocks.push([].concat.apply([], cols.map(function (k) { return k.pts; })));
    }
    // chỉnh từng cụm theo vòng tròn in sẵn (toạ độ điểm được sửa tại chỗ)
    var maxShift = Math.round(2.2 * S);
    blocks.forEach(function (pts) { var d = snapBlock(sm, pts, maxShift); if (d[0] || d[1]) pts.forEach(function (p) { p[0] += d[0]; p[1] += d[1]; }); });

    // đo độ đậm, tự đặt ngưỡng theo từng phiếu
    var all = [];
    function D(p) { var W = sm.white(p[0], p[1]), v = sm.fillRel(p[0], p[1], W); p[2] = v; p[6] = W; all.push(v); return v; }
    blocks.forEach(function (pts) { pts.forEach(D); });
    var sorted = all.slice().sort(function (a, b) { return a - b; }), lo = sorted[sorted.length >> 1];
    var darks = sorted.filter(function (v) { return v > Math.max(0.22, lo + 0.15); });
    var hi = darks.length ? darks[Math.floor(darks.length * 0.6)] : 0.6;
    var T = Math.min(0.45, Math.max(0.2, lo + 0.45 * (hi - lo))), Tlow = Math.min(T - 0.04, Math.max(0.12, lo + 0.22 * (hi - lo)));
    // Ô đã tô là ô có nét tô phủ phần lớn lòng ô: đo phần diện tích có nét tô. Vết mực, nét gạch, dấu tích đi ngang qua ô chỉ phủ một dải hẹp nên không được tính.
    var tp = opt.tp || Math.min(0.2, Math.max(0.1, lo + 0.22 * (hi - lo))), CF = opt.CF || 0.66, CP = opt.CP || 0.45, CH = opt.CH || 0.28;
    blocks.forEach(function (pts) { pts.forEach(function (p) {
      if (p[2] < Tlow - 0.03) { p[3] = 0; p[4] = 0; p[5] = 0; return; }
      var c2 = sm.center(p[0], p[1]), cv = sm.cover(c2[0], c2[1], tp, p[6]); p[3] = cv[0]; p[4] = cv[1];
      p[5] = cv[0] >= CF ? 2 : (cv[0] >= CP ? 1 : 0);
    }); });

    var flags = [];
    // cờ cảnh báo: part = sbd | made | p1 | p2 | p3; q = câu (hoặc cột với sbd, made); sub = ý a-d hoặc cột; kind = multi | faint | erased | second | partial | half
    // (partial: ô which chỉ được tô khoảng nửa ô, vẫn tính là đã tô nhưng cần giáo viên xem; erased chỉ là ghi chú có vết tẩy)
    function choose(pts, part, q, sub) {
      var r = pick(pts.map(function (p) { return p[2]; }), T, Tlow, pts.map(function (p) { return p[5]; }));
      var fl = r.flag ? { part: part, q: q, sub: sub === undefined ? null : sub, kind: r.flag } : null;
      if (fl) { if (r.second !== undefined) fl.which = r.second; flags.push(fl); }
      if (r.partial !== undefined) flags.push({ part: part, q: q, sub: sub === undefined ? null : sub, kind: 'partial', which: r.partial });
      // Hàng không có ô nào được tính, nhưng có ô mang nét tô phủ cỡ một phần ba đến gần nửa ô: KHÔNG tính là đã tô, nhưng báo (half) để giáo viên xem ảnh.
      if (r.i === -1) {
        var hb = -1, hv = 0;
        pts.forEach(function (p, k) { if (p[5] === 0 && p[2] >= Tlow && (p[3] || 0) >= CH && p[3] > hv) { hv = p[3]; hb = k; } });
        if (hb >= 0) flags.push({ part: part, q: q, sub: sub === undefined ? null : sub, kind: 'half', which: hb });
      }
      return r;
    }
    var out = { ok: true, S: S, rect: rect, marks: res.length, worst: worst, T: T, Tlow: Tlow, lo: lo, hi: hi, flags: flags };
    // đổi một điểm trên phiếu (pt) sang toạ độ trong ảnh chụp đã đưa vào, có bù sai lệch đo ở các ô định vị
    out.toPhoto = function (X, Y) {
      var p = mapH(H, X, Y), sw = 0, sx = 0, sy = 0;
      for (var m = 0; m < res.length; m++) { var dx = res[m].X - X, dy = res[m].Y - Y, q = dx * dx + dy * dy + 36, wt = 1 / (q * q); sw += wt; sx += wt * res[m].rx; sy += wt * res[m].ry; }
      return sw ? [p[0] + sx / sw, p[1] + sy / sw] : p;
    };

    function digitCols(cols, name) {
      var txt = '', det = [];
      for (var c = 0; c < cols.length; c++) {
        var r = choose(cols[c], name, c);
        det.push(r.i); txt += r.i >= 0 ? String(r.i) : (r.i === -2 ? '?' : '');
      }
      return { text: txt, cols: det, pts: cols };
    }
    out.sbd = digitCols(sbdPts, 'sbd');
    out.made = digitCols(madePts, 'made');
    out.p1 = p1Pts.map(function (pts, q) { var r = choose(pts, 'p1', q); return { ans: r.i >= 0 ? 'ABCD'[r.i] : (r.i === -2 ? '*' : ''), i: r.i, flag: r.flag, pts: pts }; });
    out.p2 = p2Pts.map(function (rows, q) {
      return rows.map(function (pts, k) { var r = choose(pts, 'p2', q, k); return { ans: r.i >= 0 ? 'ĐS'[r.i] : (r.i === -2 ? '*' : ''), i: r.i, flag: r.flag, pts: pts }; });
    });
    out.p3 = p3Pts.map(function (cols, q) {
      var txt = '', det = [];
      cols.forEach(function (col, c) {
        var r = choose(col.pts, 'p3', q, c), ch = '';
        if (r.i === -2) ch = '?';
        else if (r.i >= 0) ch = col.sym ? (r.i === 0 ? col.sym : String(r.i - 1)) : String(r.i);
        det.push(r.i); txt += ch;
      });
      return { text: txt, cols: det, pts: cols.map(function (k) { return k.pts; }) };
    });
    return out;
  }

  // Dò nhanh vị trí phiếu trong một khung hình nhỏ (dùng khi quét liên tục): trả về 4 góc theo thứ tự trên-trái, trên-phải, dưới-phải, dưới-trái của phiếu.
  function find(gray, w, h) {
    var L = Math.max(w, h), I = integral(gray, w, h);
    var bin = binarize(gray, w, h, I, Math.max(12, Math.round(L / 40)), 0.72);
    var blobs = squareBlobs(gray, bin, w, h, I, 1.0e-5 * L * L, 9e-4 * L * L);
    if (blobs.length < 4) return null;
    var loc = locate(blobs, w, h); if (!loc) return null;
    var B = TPL.big, quad = [B[0], B[2], B[7], B[6]].map(function (p) { return mapH(loc.H, p[0], p[1]); });
    return { quad: quad, small: loc.small, cnt: loc.cnt };
  }

  return { TPL: TPL, process: process, find: find, grayFromRGBA: grayFromRGBA };
});
