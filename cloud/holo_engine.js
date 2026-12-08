/* HOLO_ENGINE_V=10.2 */
(function(){
  if (window.__HOLO_TV_V102__) return;
  window.__HOLO_TV_V102__ = true;

  // Clear older v10/v101 download caches once so fresh 480p/720p/1080p + FSL/10Gbps links load
  try {
    Object.keys(localStorage).forEach(function(k) {
      if (/^holo_(?:m|vt|r)_v10(?:1)?_/.test(k)) localStorage.removeItem(k);
    });
  } catch (_) {}

  const BASE = "https://new17.hdhub4u.cl";
  const SRCH = "https://search.pingora.fyi/collections/post/documents/search";
  const origFetch = window.__HOLO_ORIG_FETCH__ || window.fetch.bind(window);
  window.__HOLO_ORIG_FETCH__ = origFetch;

  const pending = {};
  const vPending = {};
  const inflight = {};
  let seq = 0;

  function makeQueue(limit) {
    let active = 0;
    const q = [];
    function next() {
      if (active >= limit || !q.length) return;
      active++;
      const item = q.shift();
      Promise.resolve().then(item.fn).then(
        function(res) { active--; next(); item.resolve(res); },
        function(err) { active--; next(); item.reject(err); }
      );
    }
    return function(fn) {
      return new Promise(function(resolve, reject) {
        q.push({ fn: fn, resolve: resolve, reject: reject });
        next();
      });
    };
  }

  const netQueue = makeQueue(12);
  const probeQueue = makeQueue(10);

  function withCap(promise, ms, fallbackVal) {
    return Promise.race([
      promise,
      new Promise(function(resolve) { setTimeout(function() { resolve(fallbackVal); }, ms); })
    ]);
  }

  function firstWinner(promises) {
    return new Promise(function(resolve) {
      if (!promises || !promises.length) return resolve(null);
      let left = promises.length, done = false;
      promises.forEach(function(p) {
        Promise.resolve(p).then(function(val) {
          if (!done && val && (!Array.isArray(val) || val.length > 0)) {
            done = true;
            resolve(val);
          } else {
            left--;
            if (!done && left === 0) resolve(null);
          }
        }, function() {
          left--;
          if (!done && left === 0) resolve(null);
        });
      });
    });
  }

  window.__mb3NativeCb = function(id, status, finalUrl, b64) {
    const fn = pending[id];
    if (!fn) return;
    delete pending[id];
    let text = "";
    try {
      const bin = atob(b64 || "");
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      text = new TextDecoder("utf-8").decode(bytes);
    } catch (_) {
      try { text = atob(b64 || ""); } catch (_) {}
    }
    fn({ ok: status >= 200 && status < 300, status: status, finalUrl: finalUrl || "", text: text });
  };

  window.__mb3VerifyCb = function(id, jsonStr) {
    const fn = vPending[id];
    if (!fn) return;
    delete vPending[id];
    try { fn(JSON.parse(jsonStr || "{}")); } catch (_) { fn({ ok: false }); }
  };

  function nativeGet(url, ref, ms, isBg) {
    const run = function() {
      return new Promise(function(resolve) {
        if (!window.AndroidBridge || !window.AndroidBridge.fetchAsync) {
          return resolve({ ok: false, status: 0, finalUrl: url, text: "" });
        }
        const id = "r_" + (++seq) + "_" + Date.now();
        const timer = setTimeout(function() {
          if (pending[id]) {
            delete pending[id];
            resolve({ ok: false, status: 408, finalUrl: url, text: "" });
          }
        }, ms || 6500);
        pending[id] = function(res) { clearTimeout(timer); resolve(res); };
        if (isBg && window.AndroidBridge.fetchBgAsync) {
          window.AndroidBridge.fetchBgAsync(id, url, ref || "");
        } else {
          window.AndroidBridge.fetchAsync(id, url, ref || "");
        }
      });
    };
    return isBg ? run() : netQueue(run);
  }

  function verifyMedia(url, ref, ms) {
    return probeQueue(function() {
      return new Promise(function(resolve) {
        if (!window.AndroidBridge || !window.AndroidBridge.verifyMediaAsync) {
          return resolve({ ok: false, finalUrl: url, sizeStr: "", mime: "" });
        }
        const id = "v_" + (++seq) + "_" + Date.now();
        const timer = setTimeout(function() {
          if (vPending[id]) {
            delete vPending[id];
            resolve({ ok: false, finalUrl: url, sizeStr: "", mime: "" });
          }
        }, ms || 8500);
        vPending[id] = function(res) { clearTimeout(timer); resolve(res || { ok: false }); };
        window.AndroidBridge.verifyMediaAsync(id, url, ref || "");
      });
    });
  }

  function cGet(k, ttl) {
    try {
      const v = JSON.parse(localStorage.getItem(k) || "null");
      if (v && (Date.now() - v.t) < ttl) return v.d;
    } catch (_) {}
    return null;
  }

  function cSet(k, d) {
    try { localStorage.setItem(k, JSON.stringify({ t: Date.now(), d: d })); } catch (_) {}
  }

  function makeKvKey(prefix, rawUrl) {
    const slug = String(rawUrl || "").replace(/^https?:\/\/[^/]+/i, "").replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_").slice(-62);
    return (prefix + "_" + slug).slice(0, 78);
  }

  async function kvGet(key) {
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(function() { ctrl.abort(); }, 1600);
      const r = await origFetch("/api/kv_cache?k=" + encodeURIComponent(key), { signal: ctrl.signal });
      clearTimeout(tid);
      if (r.ok) {
        const j = await r.json();
        if (j && j.top_links && j.top_links.length) return j;
      }
    } catch (_) {}
    return null;
  }

  function kvPut(key, obj) {
    try {
      origFetch("/api/kv_cache?k=" + encodeURIComponent(key), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(obj)
      }).catch(function(){});
    } catch (_) {}
  }

  function cleanT(s) {
    return String(s || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;|&#038;/g, "&")
      .replace(/&#8211;|&#8212;/g, "-")
      .replace(/&#8217;|&#x27;/g, "'")
      .replace(/\s*[–—|-]\s*HDHub4u.*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normPostUrl(u) {
    return String(u || "").trim().replace(/^https?:\/\/[^/]*hdhub4u[^/]*/i, BASE).replace(/\/+$/, "") + "/";
  }

  function mkJson(obj) {
    return new Response(JSON.stringify(obj), { status: 200, headers: { "Content-Type": "application/json" } });
  }

  function imgBaseName(u) {
    try { return (u || "").split("?")[0].split("/").pop().toLowerCase(); } catch (_) { return ""; }
  }

  function rot13(s) {
    return String(s || "").replace(/[a-zA-Z]/g, function(c) {
      return String.fromCharCode((c <= "Z" ? 90 : 122) >= (c = c.charCodeAt(0) + 13) ? c : c - 26);
    });
  }

  function safeAtob(s) {
    try {
      const clean = String(s || "").replace(/[^A-Za-z0-9+/=_-]/g, "").replace(/-/g, "+").replace(/_/g, "/");
      const pad = clean.length % 4 ? clean + "=".repeat(4 - (clean.length % 4)) : clean;
      return atob(pad);
    } catch (_) { return ""; }
  }

  function decodeRedirectToken(html) {
    try {
      const m = html.match(/s\s*\(\s*['"]o['"]\s*,\s*['"]([^'"]{16,})['"]/i)
        || html.match(/ck\s*\(\s*['"]_wp_http_\d*['"]\s*,\s*['"]([^'"]{16,})['"]/i);
      if (!m) return "";
      let step1 = safeAtob(m[1]);
      if (!step1) return "";
      let step2 = safeAtob(step1);
      for (const c of [step1, step2, rot13(step1), rot13(step2)]) {
        if (!c) continue;
        if (/^https?:\/\//i.test(c.trim()) && !/greenmotors|gadgetsweb|taazabull|cryptoinsights/i.test(c)) return c.trim();
        let dec = safeAtob(c);
        for (const s of [c, dec, rot13(dec)]) {
          if (!s) continue;
          if (s.trim().startsWith("{")) {
            try {
              const obj = JSON.parse(s);
              if (obj && obj.o) {
                const u = safeAtob(obj.o) || obj.o;
                if (/^https?:\/\//i.test(u) && !/greenmotors|gadgetsweb|taazabull/i.test(u)) return u.trim();
              }
            } catch (_) {}
          }
          const hm = s.match(/https?:\/\/[^\s"'<>\\]+/i);
          if (hm && !/greenmotors|gadgetsweb|taazabull|cryptoinsights/i.test(hm[0])) return hm[0];
        }
      }
    } catch (_) {}
    return "";
  }

  function decodeB64ParamUrl(u) {
    try {
      const parsed = new URL(u);
      if (/greenmotors|gadgetsweb|taazabull|cryptoinsights/i.test(parsed.hostname)) return "";
      for (const k of ["r", "id", "url", "link", "u"]) {
        const v = parsed.searchParams.get(k);
        if (v && v.length >= 16) {
          const dec = safeAtob(v);
          if (/^https?:\/\//i.test(dec.trim())) return dec.trim();
        }
      }
    } catch (_) {}
    return "";
  }

  function parseCards(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    let nodes = doc.querySelectorAll("li.thumb");
    if (!nodes.length) nodes = doc.querySelectorAll("article, figure");
    const out = [], seen = new Set();
    nodes.forEach(function(el) {
      const a = el.querySelector("a[href]");
      if (!a) return;
      let href = (a.getAttribute("href") || "").trim();
      if (!href) return;
      if (href.startsWith("/")) href = BASE + href;
      if (!href.startsWith("http")) return;
      href = href.replace(/^https?:\/\/[^/]*hdhub4u[^/]*/i, BASE);
      if (/\/(category|tag|page)\//i.test(href) || seen.has(href)) return;
      const imgEl = el.querySelector("img");
      let img = "";
      if (imgEl) img = (imgEl.getAttribute("data-src") || imgEl.getAttribute("data-lazy-src") || imgEl.getAttribute("src") || "").trim();
      const tEl = el.querySelector("p, figcaption, h1, h2, h3, h4");
      let title = cleanT((tEl ? tEl.textContent : "") || (imgEl ? imgEl.getAttribute("alt") : "") || a.getAttribute("title") || "");
      if (title.length < 2) return;
      seen.add(href);
      out.push({ title: title, img: img, url: href });
    });
    return out;
  }

  function detectQuality(str) {
    if (/\b(?:2160p|4k)\b/i.test(str)) return "4K";
    if (/\b1080p\b/i.test(str)) return "1080p";
    if (/\b720p\b/i.test(str)) return "720p";
    if (/\b480p\b/i.test(str)) return "480p";
    return "";
  }

  function detectSize(str) {
    const m = String(str || "").match(/\b(\d+(?:\.\d+)?\s*(?:GB|MB))\b/i);
    return m ? m[1].replace(/\s+/g, " ").toUpperCase() : "";
  }

  function detectEpisode(str) {
    const m = String(str || "").match(/\b(?:episode|ep)\s*[-:#]?\s*(\d{1,3})\b/i);
    return m ? parseInt(m[1], 10) : 0;
  }

  function buildExtraTags(combo, quality, epNum, aText) {
    const tags = [];
    if (epNum > 0 && !/^EP\s/i.test(quality)) tags.push("EP " + epNum);
    if (/\b10bit\b/i.test(combo)) tags.push("10Bit");
    if (/\bhevc|x265\b/i.test(combo)) tags.push("HEVC");
    else if (/\bx264\b/i.test(combo)) tags.push("x264");
    if (/\bzip|pack|complete\b/i.test(combo)) tags.push("Pack");
    if (/\bhindi\b/i.test(combo) && /\benglish|dual\b/i.test(combo)) tags.push("Dual Audio");
    else if (/\bhindi\b/i.test(combo)) tags.push("Hindi");
    let extra = tags.join(" • ");
    if (!extra && aText && aText.toLowerCase() !== quality.toLowerCase() && !/^(download|watch|links?|hubcloud|hubdrive|drive)$/i.test(aText)) {
      extra = aText.slice(0, 36);
    }
    return extra;
  }

  function parseMoviePage(html, pageUrl) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const h1 = doc.querySelector("h1.page-title, h1.entry-title, h1, title");
    const title = cleanT(h1 ? h1.textContent : "Movie");
    const og = doc.querySelector('meta[property="og:image"]');
    let poster = og ? (og.getAttribute("content") || "").trim() : "";
    const imdbM = html.match(/imdb\.com\/title\/(tt\d{6,9})/i) || html.match(/\b(tt\d{7,9})\b/);
    const imdb = imdbM ? imdbM[1] : "";

    const rawBody = doc.querySelector(".page-body, .entry-content, .post-content, .single-post-content, article") || doc.body;
    const body = rawBody.cloneNode(true);
    body.querySelectorAll("li.thumb, .related, .related-posts, .yarpp-related, .recent-movies, aside, footer, header, nav, .sidebar, .comments, script, style").forEach(function(el) {
      el.remove();
    });

    const screenshots = [];
    const seenImg = new Set();
    const posterFile = imgBaseName(poster);
    const badImgRe = /(whatsapp|wa\.me|join|telegram|t\.me|channel|banner|promo|ads|logo|icon|avatar|emoji|imdb|rating|button|gif|badge|how-to|download-now|subscribe|follow|tmdb\.org\/t\/p\/w2|tmdb\.org\/t\/p\/w3)/i;

    body.querySelectorAll("img").forEach(function(im) {
      const src = (im.getAttribute("data-src") || im.getAttribute("data-lazy-src") || im.getAttribute("src") || "").trim();
      if (!src || !src.startsWith("http") || seenImg.has(src)) return;
      const alt = (im.getAttribute("alt") || "") + " " + (im.getAttribute("class") || "");
      const parentA = im.closest ? im.closest("a") : null;
      const pHref = parentA ? (parentA.getAttribute("href") || "") : "";
      if (badImgRe.test(src) || badImgRe.test(alt) || badImgRe.test(pHref)) return;
      if (pHref && /hdhub4u/i.test(pHref) && !/\.(jpg|jpeg|png|webp)(\?|$)/i.test(pHref)) return;
      const fname = imgBaseName(src);
      if (poster && (src === poster || (posterFile && fname === posterFile))) return;
      seenImg.add(src);
      if (!poster) poster = src;
      else if (screenshots.length < 6) screenshots.push(src);
    });

    const links = [];
    const seenL = new Set();
    const skipHrefRe = /(hdhub4u|4khdhub|hdplay4u|myimg\.click|catimages|t\.me|telegram|whatsapp|wa\.me|facebook|twitter|instagram|imdb\.com|youtube\.com|youtu\.be|mailto:|#|\/category\/|\/tag\/|\/genre\/|how-to-download)/i;
    const hostRe = /(greenmotors|gadgetsweb|taazabull|homedecomponent|techyboy|bloggingvector|hubcloud|hubcdn|hubdrive|hblinks|gdflix|gdtot|filepress|pixeldrain|crypto|vcloud|fastdl|drive\.|gofile|hdstream)/i;
    const junkLabelRe = /^(?:hdhub4u|4khdhub|hdplay4u|home|action|adventure|animation|biography|comedy|crime|documentary|drama|family|fantasy|history|horror|music|mystery|romance|sci-?fi|sport|thriller|war|western|bollywood|hollywood|hindi|english|dual\s*audio|web\s*series|movies?|how\s*to\s*download|watch\s*online|play|trailer|sample)$/i;

    let ctxQ = "", ctxSz = "", ctxEp = 0, ctxRaw = "";
    const elements = body.querySelectorAll("h1, h2, h3, h4, h5, h6, p, div, li, a");
    elements.forEach(function(el) {
      const tag = (el.tagName || "").toUpperCase();
      if (tag !== "A") {
        if (tag === "DIV" && el.querySelector("h1,h2,h3,h4,h5,p,div")) return;
        const ownTxt = cleanT(el.textContent || "");
        if (ownTxt.length >= 3 && ownTxt.length <= 170) {
          const q = detectQuality(ownTxt);
          const ep = detectEpisode(ownTxt);
          if (q) {
            ctxQ = q;
            ctxSz = detectSize(ownTxt) || "";
            ctxRaw = ownTxt;
            if (!ep) ctxEp = 0;
          }
          if (ep > 0) {
            ctxEp = ep;
            if (!q) ctxSz = detectSize(ownTxt) || "";
            ctxRaw = ownTxt;
          }
        }
        return;
      }

      const href = (el.getAttribute("href") || "").trim().replace(/&amp;/g, "&");
      if (!href || !href.startsWith("http") || seenL.has(href) || skipHrefRe.test(href)) return;

      const aText = cleanT(el.textContent || "");
      if (junkLabelRe.test(aText)) return;
      if (/greenmotors|gadgetsweb|taazabull/i.test(href) && href.indexOf("?id=") === -1) return;

      const parentT = el.parentElement ? cleanT(el.parentElement.textContent || "") : "";
      const safeParent = parentT.length <= 160 ? parentT : "";
      const combo = [aText, safeParent, ctxRaw].filter(Boolean).join(" | ");
      if (!hostRe.test(href) && !/(480p|720p|1080p|2160p|4k|episode|ep\s*\d|download|pack|season|hubcloud|drive)/i.test(combo)) return;

      seenL.add(href);
      const localQ = detectQuality(aText + " " + safeParent);
      const localEp = detectEpisode(aText + " " + safeParent);
      const localSz = detectSize(aText + " " + safeParent);

      const epNum = localEp || ctxEp;
      const isPack = /\b(?:zip|pack|complete)\b/i.test(aText + " " + safeParent + " " + ctxRaw);
      let quality = localQ || (ctxQ && (!localEp || isPack) ? ctxQ : "") || (epNum ? ("EP " + epNum) : "");
      if (!quality) quality = isPack ? "Pack" : (aText || "Download").slice(0, 22);

      const size = localSz || ctxSz || "";
      const extra = buildExtraTags(combo, quality, isPack ? 0 : epNum, aText);
      const label = (quality + (extra ? " • " + extra : "")).slice(0, 72);

      links.push({
        quality: quality,
        ep: isPack ? 0 : epNum,
        isPack: isPack,
        label: label,
        extra: extra,
        size: size,
        url: href
      });
    });

    return { title: title, poster: poster, source: pageUrl, imdb: imdb, screenshots: screenshots, links: links };
  }

  async function fetchMovieNative(mvUrl, isBg) {
    const target = normPostUrl(mvUrl);
    const ck = "holo_m_v102_" + target.slice(-80);
    const cached = cGet(ck, 1800000);
    if (cached && ((cached.links && cached.links.length) || cached.poster)) return cached;
    if (inflight[ck]) return inflight[ck];
    inflight[ck] = (async function() {
      try {
        const nr = await nativeGet(target, BASE + "/", 6500, isBg);
        if (nr.ok && nr.text) {
          const parsed = parseMoviePage(nr.text, target);
          if (parsed.links.length > 0 || parsed.poster) {
            cSet(ck, parsed);
            return parsed;
          }
        }
      } catch (_) {}
      finally { delete inflight[ck]; }
      return null;
    })();
    return inflight[ck];
  }

  function hostPriority(u) {
    if (/hubcloud|gamerxyt/i.test(u)) return 1;
    if (/pixeldrain/i.test(u)) return 2;
    if (/hubcdn|vcloud/i.test(u)) return 3;
    if (/hblinks/i.test(u)) return 4;
    if (/greenmotors|gadgetsweb|taazabull/i.test(u)) return 5;
    if (/gdflix|hubdrive/i.test(u)) return 6;
    return 9;
  }

  function serverKind(u, tx) {
    const s = (u + " " + (tx || "")).toLowerCase();
    if (/pixeldrain/.test(s)) return { key: "pd", label: "Pixeldrain Direct" };
    if (/fsl|gigabytes|fcdn|fsl-/.test(s)) return { key: "fsl", label: "FSL Direct" };
    if (/googleusercontent/.test(s)) return { key: "goog", label: "Google Direct" };
    if (/r2\.dev|workers\.dev|10gbps|gpdl|hubcdn|cdn/.test(s)) return { key: "r2", label: "10Gbps Direct" };
    return { key: "dir", label: "Direct Server" };
  }

  // Probe ALL candidate URLs directly with Range: bytes=0-63 (follows 6 redirects natively!)
  async function probeCandidatesWithFallback(rawCands, ref) {
    const uniq = [], seenRaw = new Set();
    const junkRe = /(xmlrpc|wp-json|wp-content|wp-includes|buzzheavier|buzzserver|zipdisk|t\.me|telegram|whatsapp|hdhub4u|instagram|facebook|youtube|short\.|ouo\.|gplinks|v2links|ads|trailer|sample|\.js($|\?)|\.css($|\?)|\.png($|\?)|\.jpg($|\?)|\.webp($|\?))/i;

    function pushCand(u, tx) {
      if (!u || !u.startsWith("http") || junkRe.test(u) || seenRaw.has(u)) return;
      seenRaw.add(u);
      uniq.push({ url: u, tx: tx || "" });
    }

    for (const c of rawCands) {
      let u = String(c.url || "").replace(/&amp;/g, "&").trim();
      if (!u.startsWith("http") || junkRe.test(u)) continue;
      const pdm = u.match(/https?:\/\/pixeldrain\.(?:com|dev)\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
      if (pdm) {
        pushCand("https://pixeldrain.dev/api/file/" + pdm[1] + "?download", c.tx || "Pixeldrain");
        pushCand("https://pixeldrain.com/api/file/" + pdm[1] + "?download", c.tx || "Pixeldrain");
      } else {
        const decP = decodeB64ParamUrl(u);
        if (decP && decP !== u) pushCand(decP, c.tx || "");
        pushCand(u, c.tx || "");
      }
      if (uniq.length >= 10) break;
    }
    if (!uniq.length) return { verified: [], htmlRetry: [] };

    const probed = await Promise.all(uniq.map(async function(c) {
      const v = await verifyMedia(c.url, ref || "", 8200);
      return { cand: c, v: v };
    }));

    const verified = [], htmlRetry = [], seenFinal = new Set(), seenKind = new Set();
    for (const item of probed) {
      const v = item.v || {};
      if (v.ok && v.finalUrl) {
        const fu = v.finalUrl;
        if (seenFinal.has(fu)) continue;
        const sk = serverKind(fu, item.cand.tx);
        if (seenKind.has(sk.key)) continue;
        seenFinal.add(fu);
        seenKind.add(sk.key);
        const lbl = sk.label + (v.sizeStr ? (" • " + v.sizeStr) : "");
        verified.push({ label: lbl, url: fu, size: v.sizeStr || "" });
      } else if (!/pixeldrain/i.test(item.cand.url) && v.status === 200 && /html/i.test(v.mime || "")) {
        // Returned an HTML intermediate page (like hubcdn.fans / gpdl / gdflix) -> unwrap it!
        htmlRetry.push({ url: v.finalUrl || item.cand.url, tx: item.cand.tx });
      }
    }
    return { verified: verified.slice(0, 3), htmlRetry: htmlRetry.slice(0, 3) };
  }

  async function unwrapHtmlMirror(u, tx, ref) {
    try {
      const r = await nativeGet(u, ref, 5500, false);
      if (!r.ok) return [];
      const found = [];
      const fUrl = r.finalUrl || u;
      if (fUrl && fUrl !== u) {
        found.push({ url: fUrl, tx: tx });
        const decF = decodeB64ParamUrl(fUrl);
        if (decF) found.push({ url: decF, tx: tx });
      }
      const html = r.text || "";
      if (!html) return found;

      // 1. Explicit download buttons (#vd, #download, .btn-success, .btn-primary)
      try {
        const doc = new DOMParser().parseFromString(html, "text/html");
        doc.querySelectorAll("a#vd[href], a#download[href], a.btn-success[href], a.btn-primary[href], a[download][href]").forEach(function(a) {
          const raw = (a.getAttribute("href") || "").trim();
          if (!raw || raw.startsWith("#") || raw.startsWith("javascript:")) return;
          try {
            const abs = new URL(raw, fUrl).href;
            if (abs.startsWith("http") && abs !== u && abs !== fUrl) found.push({ url: abs, tx: tx });
          } catch (_) {}
        });
      } catch (_) {}

      // 2. JS redirects / reurl / var url
      const reList = [
        /(?:var|let|const)\s+(?:reurl|url|link|dl_url|download_url)\s*=\s*['"](https?:\/\/[^'"]+)['"]/gi,
        /location\.(?:href|replace)\s*(?:=|\()\s*['"](https?:\/\/[^'"]+)['"]/gi,
        /window\.open\s*\(\s*['"](https?:\/\/[^'"]+)['"]/gi,
      ];
      reList.forEach(function(rx) {
        let m;
        while ((m = rx.exec(html)) !== null) {
          const cand = m[1].replace(/&amp;/g, "&").trim();
          const inner = decodeB64ParamUrl(cand) || cand;
          if (inner.startsWith("http")) found.push({ url: inner, tx: tx });
        }
      });

      // 3. Direct binary/CDN regex
      const m2 = html.match(/https?:\/\/(?:video-downloads\.googleusercontent\.com|[^\s"'<>]+?\.r2\.dev\/[^\s"'<>]+|[^\s"'<>]*(?:fsl|gigabytes|gpdl|hubcdn)[^\s"'<>]+|pixeldrain\.(?:com|dev)\/(?:api\/file|u)\/[A-Za-z0-9_-]+|[^\s"'<>]+?\.(?:mp4|mkv|zip)(?:\?[^\s"'<>]*)?)[^\s"'<>]*/gi) || [];
      m2.forEach(function(x) { found.push({ url: x, tx: tx }); });
      return found;
    } catch (_) {
      return [];
    }
  }

  function extractHblinksExternalHosts(html, baseUrl) {
    const out = [], seen = new Set();
    try {
      const pdoc = new DOMParser().parseFromString(html, "text/html");
      const scope = pdoc.querySelector(".entry-content, .post-content, article, main") || pdoc.body;
      scope.querySelectorAll("a[href]").forEach(function(a) {
        const rawH = (a.getAttribute("href") || "").trim().replace(/&amp;/g, "&");
        if (!rawH || rawH.startsWith("#") || rawH.startsWith("javascript:")) return;
        let h = rawH;
        try { h = new URL(rawH, baseUrl).href; } catch (_) {}
        if (!h.startsWith("http") || seen.has(h)) return;
        if (/hblinks\.|xmlrpc|wp-json|wp-content|wp-includes|feed|telegram|t\.me|whatsapp|hdhub4u|wordpress|buzzheavier|zipdisk|instagram|facebook|twitter/i.test(h)) return;
        const tx = cleanT(a.textContent || "");
        if (/hubcloud|vcloud|hubcdn|pixeldrain|hubdrive|gdflix|filepress|gdtot|gamerxyt|gofile|fastdl|drive|cloud/i.test(h + " " + tx)) {
          seen.add(h);
          out.push(h);
        }
      });
    } catch (_) {}
    out.sort(function(a, b) { return hostPriority(a) - hostPriority(b); });
    return out;
  }

  function extractMirrorPageButtons(html, fUrl) {
    const out = [], seen = new Set();
    try {
      const pdoc = new DOMParser().parseFromString(html, "text/html");
      pdoc.querySelectorAll("a[href]").forEach(function(a) {
        const rawH = (a.getAttribute("href") || "").trim().replace(/&amp;/g, "&");
        if (!rawH || rawH.startsWith("#") || rawH.startsWith("javascript:")) return;
        let h = rawH;
        try { h = new URL(rawH, fUrl).href; } catch (_) {}
        if (!h.startsWith("http") || seen.has(h)) return;
        const tx = cleanT(a.textContent || "");
        const cls = (a.getAttribute("class") || "") + " " + (a.getAttribute("id") || "");
        if (/xmlrpc|wp-json|buzzheavier|buzzserver|zipdisk|telegram|t\.me|whatsapp|hdhub4u|hubcloud\.php|instagram|facebook|twitter|mailto:/i.test(h + " " + tx)) return;

        const isBtn = /\bbtn\b|\bvd\b|\bdownload\b/i.test(cls) || /(fsl|pixel|10gbps|direct|download|cloud|instant|server|fast|cdn)/i.test(tx);
        const isHost = /pixeldrain|googleusercontent|r2\.dev|gigabytes|fsl|hubcdn|gpdl|workers\.dev\/dl|carnewz|cryptoinsights|fcdn|filebee|fastcloud|zfile|\.(?:mp4|mkv|zip)(?:\?|$)/i.test(h);

        if (isHost || (isBtn && !/home|login|register|dmca|contact|about|privacy/i.test(tx + " " + h))) {
          seen.add(h);
          out.push({ url: h, tx: tx });
        }
      });
    } catch (_) {}
    return out;
  }

  function findNextHopFromDom(html, curUrl, fUrl) {
    try {
      const pdoc = new DOMParser().parseFromString(html, "text/html");
      const dlBtn = pdoc.querySelector("a#download[href], a#vd[href], a.btn[href*='hubcloud.php'], a[href*='hubcloud.php']");
      if (dlBtn) {
        const h = new URL(dlBtn.getAttribute("href"), fUrl).href;
        if (h && h !== curUrl && h !== fUrl && !/xmlrpc|wp-json/i.test(h)) return h;
      }
      const anchors = Array.from(pdoc.querySelectorAll("a[href]"));
      for (const a of anchors) {
        const rawH = (a.getAttribute("href") || "").trim().replace(/&amp;/g, "&");
        if (!rawH || rawH.startsWith("#") || rawH.startsWith("javascript:")) continue;
        let h = rawH;
        try { h = new URL(rawH, fUrl).href; } catch (_) {}
        if (!h.startsWith("http") || h === curUrl || h === fUrl) continue;
        if (/hblinks\.|xmlrpc|wp-json|hdhub4u|t\.me|telegram|whatsapp|instagram|facebook|twitter|buzzheavier|zipdisk/i.test(h)) continue;
        const tx = cleanT(a.textContent || "");
        if (/generate\s+direct\s+download|direct\s+download\s+link|hubcloud\.php|gamerxyt/i.test(tx + " " + h)) {
          return h;
        }
      }
    } catch (_) {}
    return "";
  }

  async function resolveNativeVerified(startUrl, depth) {
    const d = depth || 0;
    const t0 = Date.now();
    let cur = String(startUrl || "").replace(/&amp;/g, "&").trim();
    const b64u = decodeB64ParamUrl(cur);
    if (b64u) cur = b64u;
    let bestRef = cur;

    for (let hop = 0; hop < 6; hop++) {
      if (Date.now() - t0 > 12500) break;

      if (/\.(mp4|mkv|zip)(\?|$)/i.test(cur) || /googleusercontent\.com|pixeldrain\.(?:com|dev)\/(?:api\/file|u\/)|r2\.dev|fsl\.gigabytes|workers\.dev\/dl/i.test(cur)) {
        const res = await probeCandidatesWithFallback([{ url: cur, tx: "Direct" }], bestRef);
        return res.verified;
      }

      let nr = await nativeGet(cur, bestRef, 6000, false);
      if (!nr.ok || !nr.text) break;
      let html = nr.text;
      let fUrl = nr.finalUrl || cur;
      bestRef = fUrl;

      // Check if redirect landed on a URL with base64 param (e.g. hubcdn.fans/?r=...)
      const fDec = decodeB64ParamUrl(fUrl);
      if (fDec && fDec !== fUrl && fDec !== cur) {
        cur = fDec;
        bestRef = fUrl;
        continue;
      }

      if (/location\.reload|document\.cookie/i.test(html) && html.length < 15000 && !/hubcloud\.php|pixeldrain|googleusercontent/i.test(html)) {
        const nr2 = await nativeGet(fUrl, fUrl, 4800, false);
        if (nr2.ok && nr2.text) { html = nr2.text; fUrl = nr2.finalUrl || fUrl; bestRef = fUrl; }
      }

      // PARALLEL hblinks.lol race: try top 4 external hosts simultaneously (hubcloud + hubcdn + hubdrive + gdflix)
      if (d === 0 && /hblinks\./i.test(fUrl)) {
        const hbLinks = extractHblinksExternalHosts(html, fUrl);
        if (!hbLinks.length) return [];
        const win = await withCap(
          firstWinner(hbLinks.slice(0, 4).map(function(u) { return resolveNativeVerified(u, 1); })),
          11500,
          null
        );
        return win || [];
      }

      // Mirror page buttons (HubCloud.php / GamerXYT / HubCDN / GDFlix / VCloud)
      const isMirrorPage = /hubcloud\.php|gamerxyt|hubcdn\.|gpdl\.|gdflix|vcloud|fsl\s*server|pixelserver|10gbps|download\s*file/i.test(fUrl + " " + html);
      let rawCands = isMirrorPage ? extractMirrorPageButtons(html, fUrl) : [];

      const directRe = /https?:\/\/(?:video-downloads\.googleusercontent\.com|[^\s"'<>]+?\.r2\.dev\/[^\s"'<>]+|[^\s"'<>]*(?:fsl|gigabytes)[^\s"'<>]+|pixeldrain\.(?:com|dev)\/(?:api\/file|u)\/[A-Za-z0-9_-]+|[^\s"'<>]+?\.(?:mp4|mkv|zip)(?:\?[^\s"'<>]*)?)[^\s"'<>]*/gi;
      (html.match(directRe) || []).forEach(function(u) { rawCands.push({ url: u, tx: "" }); });

      if (rawCands.length > 0) {
        // Step A: Probe ALL candidates directly via Range: bytes=0-63 (fast, handles 302 FSL/10Gbps/R2!)
        const p1 = await probeCandidatesWithFallback(rawCands, bestRef);
        if (p1.verified.length > 0) return p1.verified;

        // Step B: If any candidate returned an HTML intermediate page (hubcdn.fans / gpdl / gdflix), unwrap & probe!
        if (p1.htmlRetry.length > 0 && (Date.now() - t0) < 11000) {
          const unwrappedLists = await Promise.all(p1.htmlRetry.map(function(c) {
            return unwrapHtmlMirror(c.url, c.tx, bestRef);
          }));
          const flat = [];
          unwrappedLists.forEach(function(arr) { (arr || []).forEach(function(x) { flat.push(x); }); });
          if (flat.length > 0) {
            const p2 = await probeCandidatesWithFallback(flat, bestRef);
            if (p2.verified.length > 0) return p2.verified;
          }
        }
      }

      // GreenMotors / GadgetsWeb / Taazabull token decoder
      const gNext = decodeRedirectToken(html);
      if (gNext && gNext !== cur && gNext !== fUrl) {
        cur = gNext;
        bestRef = cur;
        continue;
      }

      // Next hop (DOM #download/#vd or regex)
      let nxt = findNextHopFromDom(html, cur, fUrl);
      if (!nxt) {
        const reList = [
          /https?:\/\/[^\s"'<>]+?\/hubcloud\.php[^\s"'<>]*/i,
          /https?:\/\/(?:hubcloud|vcloud|hubcdn)\.[a-z0-9.-]+\/[^\s"'<>]+/i,
          /https?:\/\/hblinks\.[a-z0-9.-]+\/archives\/[^\s"'<>]+/i,
          /https?:\/\/(?:hubdrive|gdflix)\.[a-z0-9.-]+\/[^\s"'<>]+/i,
          /(?:var|let|const)\s+(?:url|reurl|link)\s*=\s*['"](https?:\/\/[^'"]+)['"]/i,
          /location\.(?:href|replace)\s*(?:=|\()\s*['"](https?:\/\/[^'"]+)['"]/i,
          /content=["']\d+;\s*url=(https?:\/\/[^"']+)["']/i,
        ];
        for (const rx of reList) {
          const m = html.match(rx);
          if (m) {
            const cand = (m[1] || m[0]).replace(/&amp;/g, "&").trim();
            if (cand && cand !== cur && cand !== fUrl && !/xmlrpc|wp-json|hdhub4u|t\.me|telegram|whatsapp/i.test(cand)) {
              nxt = cand;
              break;
            }
          }
        }
      }
      if (nxt) {
        cur = nxt;
        bestRef = cur;
        continue;
      }
      break;
    }

    return [];
  }

  async function resolveBucketFast(bk) {
    let dead = 0;
    const wave1 = bk.cands.slice(0, 2);
    const win1 = await withCap(
      firstWinner(wave1.map(function(lk) {
        return resolveNativeVerified(lk.url, 0).then(function(ms) {
          if (ms && ms.length) return { lk: lk, mirrors: ms };
          dead++;
          return null;
        });
      })),
      13000,
      null
    );
    if (win1) return { item: win1, dead: dead };

    const wave2 = bk.cands.slice(2, 4);
    if (wave2.length) {
      const win2 = await withCap(
        firstWinner(wave2.map(function(lk) {
          return resolveNativeVerified(lk.url, 0).then(function(ms) {
            if (ms && ms.length) return { lk: lk, mirrors: ms };
            dead++;
            return null;
          });
        })),
        10500,
        null
      );
      if (win2) return { item: win2, dead: dead };
    }
    return { item: null, dead: dead || bk.cands.length };
  }

  async function verifyTopNative(mvUrl) {
    const target = normPostUrl(mvUrl);
    const ck = "holo_vt_v102_" + target.slice(-80);
    const cached = cGet(ck, 1800000);
    if (cached && cached.top_links && cached.top_links.length) return cached;
    if (inflight[ck]) return inflight[ck];

    inflight[ck] = (async function() {
      try {
        const kvKey = makeKvKey("vt102", target);
        const kvHit = await kvGet(kvKey);
        if (kvHit && kvHit.top_links && kvHit.top_links.length) {
          cSet(ck, kvHit);
          return kvHit;
        }

        const parsed = await fetchMovieNative(target, false);
        const all = (parsed && Array.isArray(parsed.links)) ? parsed.links : [];
        if (!all.length) return { top_links: [], backup_links: [], removed_dead: 0 };

        const chosenIdx = new Set();
        const buckets = [];

        for (const qKey of ["480p", "720p", "1080p", "4K"]) {
          const matches = [];
          all.forEach(function(lk, idx) {
            if (!chosenIdx.has(idx) && String(lk.quality || "").toLowerCase() === qKey.toLowerCase()) {
              matches.push({ lk: lk, idx: idx, sc: (lk.isPack ? 0 : 1) * 10 + hostPriority(lk.url) });
            }
          });
          matches.sort(function(a, b) { return a.sc - b.sc; });
          if (matches.length) {
            const pick = matches.slice(0, 4);
            pick.forEach(function(p) { chosenIdx.add(p.idx); });
            buckets.push({ titleOverride: qKey, cands: pick.map(function(p) { return p.lk; }) });
          }
        }

        // Episode-by-episode series (like Dark S1): support up to 12 episodes (not just 6!)
        if (buckets.length < 2) {
          const epMap = {};
          all.forEach(function(lk, idx) {
            if (!chosenIdx.has(idx) && lk.ep > 0) {
              if (!epMap[lk.ep]) epMap[lk.ep] = [];
              epMap[lk.ep].push({ lk: lk, idx: idx, sc: hostPriority(lk.url) });
            }
          });
          Object.keys(epMap).map(Number).sort(function(a, b) { return a - b; }).slice(0, 12).forEach(function(ep) {
            const list = epMap[ep].sort(function(a, b) { return a.sc - b.sc; });
            const pick = list.slice(0, 2);
            pick.forEach(function(p) { chosenIdx.add(p.idx); });
            buckets.push({ titleOverride: "EP " + ep, cands: pick.map(function(p) { return p.lk; }) });
          });
        }

        if (buckets.length < 3) {
          for (let i = 0; i < all.length && buckets.length < 4; i++) {
            if (!chosenIdx.has(i)) {
              chosenIdx.add(i);
              buckets.push({ titleOverride: "", cands: [all[i]] });
            }
          }
        }

        const backup_links = all.filter(function(_, idx) { return !chosenIdx.has(idx); });
        let removed_dead = 0;

        const results = await Promise.all(buckets.map(function(bk) {
          return resolveBucketFast(bk).then(function(r) {
            removed_dead += r.dead || 0;
            if (!r.item) return null;
            const lk = r.item.lk;
            const ms = r.item.mirrors;
            const bestSz = lk.size || (ms[0] && ms[0].size) || "";
            const qLbl = bk.titleOverride || lk.quality || lk.label || "Download";
            return {
              quality: qLbl,
              label: lk.label || qLbl,
              extra: lk.extra || "",
              size: bestSz,
              url: lk.url,
              mirrors: ms
            };
          });
        }));

        const top_links = results.filter(Boolean);
        const resObj = { top_links: top_links, backup_links: backup_links, removed_dead: removed_dead };
        if (top_links.length) {
          cSet(ck, resObj);
          kvPut(kvKey, resObj);
        }
        return resObj;
      } catch (_) {
        return { top_links: [], backup_links: [], removed_dead: 0 };
      } finally {
        delete inflight[ck];
      }
    })();
    return inflight[ck];
  }

  async function fetchLivePage(pg, isBg) {
    const ck = "holo_p_v10_" + pg;
    const cached = cGet(ck, 600000);
    if (cached && cached.length >= 10) return cached;
    if (inflight[ck]) return inflight[ck];
    inflight[ck] = (async function() {
      try {
        const u = pg <= 1 ? (BASE + "/") : (BASE + "/page/" + pg + "/");
        const nr = await nativeGet(u, BASE + "/", 7000, isBg);
        if (nr.ok && nr.text) {
          const items = parseCards(nr.text);
          if (items.length) {
            cSet(ck, items);
            return items;
          }
        }
      } catch (_) {}
      finally { delete inflight[ck]; }
      return [];
    })();
    return inflight[ck];
  }

  function bgPreload(pg, items) {
    if (pg < 12) setTimeout(function() { fetchLivePage(pg + 1, true).catch(function(){}); }, 900);
    if (Array.isArray(items) && items.length) {
      items.slice(0, 3).forEach(function(it, idx) {
        if (it.img) { try { var im = new Image(); im.src = it.img; } catch (_) {} }
        if (it.url) setTimeout(function() { fetchMovieNative(it.url, true).catch(function(){}); }, 1200 + idx * 500);
      });
    }
  }

  window.fetch = async function(input, init) {
    const rawUrl = typeof input === "string" ? input : (input && input.url) || "";
    try {
      const u = new URL(rawUrl, location.origin);

      if (u.pathname === "/api/search") {
        const q = (u.searchParams.get("q") || "").trim();
        if (q.length < 2) return mkJson({ q: q, items: [] });
        const ck = "holo_s_v10_" + q.toLowerCase();
        const cached = cGet(ck, 600000);
        if (cached && cached.length) return mkJson({ q: q, items: cached });
        const su = SRCH + "?q=" + encodeURIComponent(q) + "&query_by=post_title&sort_by=sort_by_date:desc&limit=24&highlight_fields=none&use_cache=true&page=1";
        const nr = await nativeGet(su, BASE + "/", 7000, false);
        if (nr.ok && nr.text) {
          try {
            const d = JSON.parse(nr.text);
            const hits = Array.isArray(d && d.hits) ? d.hits : [];
            const items = [], seen = new Set();
            for (const h of hits) {
              const doc = h.document || h || {};
              const title = cleanT(doc.post_title || doc.title || "");
              let link = String(doc.permalink || doc.url || "").trim();
              if (!title || !link) continue;
              if (link.startsWith("/")) link = BASE + link;
              else if (!link.startsWith("http")) link = BASE + "/" + link.replace(/^\/+/, "");
              link = link.replace(/^https?:\/\/[^/]*hdhub4u[^/]*/i, BASE);
              if (seen.has(link)) continue;
              seen.add(link);
              items.push({ title: title, img: String(doc.post_thumbnail || doc.img || "").trim(), url: link });
            }
            if (items.length) cSet(ck, items);
            return mkJson({ q: q, items: items });
          } catch (_) {}
        }
        return mkJson({ q: q, items: [] });
      }

      if (u.pathname === "/api/latest") {
        const pg = Math.max(1, parseInt(u.searchParams.get("page") || "1", 10) || 1);
        const ck = "holo_p_v10_" + pg;
        const cached = cGet(ck, 600000);
        if (cached && cached.length >= 10) {
          bgPreload(pg, cached);
          return mkJson({ page: pg, items: cached });
        }
        const live = await fetchLivePage(pg, false);
        if (live.length) {
          bgPreload(pg, live);
          return mkJson({ page: pg, items: live });
        }
      }

      if (u.pathname === "/api/movie") {
        const mv = (u.searchParams.get("url") || "").trim();
        if (mv.startsWith("http")) {
          const parsed = await fetchMovieNative(mv, false);
          if (parsed) return mkJson(parsed);
        }
        return mkJson({ title: "Movie", poster: "", source: mv, imdb: "", screenshots: [], links: [] });
      }

      if (u.pathname === "/api/verify_top") {
        const mv = (u.searchParams.get("url") || "").trim();
        if (mv.startsWith("http")) return mkJson(await verifyTopNative(mv));
        return mkJson({ top_links: [], backup_links: [], removed_dead: 0 });
      }

      if (u.pathname === "/api/resolve") {
        const ru = (u.searchParams.get("url") || "").trim();
        if (!ru.startsWith("http")) return mkJson({ mirrors: [] });
        const ck = "holo_r_v102_" + ru.slice(-80);
        const cached = cGet(ck, 1200000);
        if (cached && cached.length) return mkJson({ mirrors: cached });
        const mirrors = await withCap(resolveNativeVerified(ru, 0), 12500, []);
        if (mirrors.length) cSet(ck, mirrors);
        return mkJson({ mirrors: mirrors });
      }
    } catch (_) {}
    return origFetch(input, init);
  };
})();
