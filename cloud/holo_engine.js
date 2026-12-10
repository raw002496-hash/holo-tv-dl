/* HOLO_ENGINE_V=12.1 */
(function(){
  if (window.__HOLO_TV_V121__) return;
  window.__HOLO_TV_V121__ = true;
  window.__HOLO_TV_V12__ = true;
  window.__HOLO_TV_V11__ = true;
  window.__HOLO_TV_V10__ = true;
  window.__HOLO_TV_V101__ = true;
  window.__HOLO_TV_V102__ = true;
  window.__HOLO_TV_V103__ = true;

  // Clear older v10/v11 caches once so v12 fresh verified links load
  try {
    Object.keys(localStorage).forEach(function(k) {
      if (/^holo_(?:m|vt|r)_v1(?:0|1|2_)/.test(k)) localStorage.removeItem(k);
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

  function sleep(ms) {
    return new Promise(function(resolve) { setTimeout(resolve, ms); });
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

  // ---- CRITICAL FIX: Check ONLY hostname (never reject video filenames like "...HDHub4u.Tv.mkv"!) ----
  function getHost(u) {
    try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ""; }
  }

  function isBlockedHost(u) {
    const h = getHost(u);
    if (!h) return true;
    return /(?:^|\.)(?:hdhub4u|4khdhub|hdplay4u|t\.me|telegram\.me|telegram\.org|whatsapp\.com|wa\.me|facebook\.com|fb\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|youtu\.be|imdb\.com|buzzheavier\.com|buzzserver|myimg\.click|catimages|themoviedb\.org|tmdb\.org|wordpress\.org|w3\.org)/i.test(h);
  }

  function isJunkUrl(u) {
    if (!u || !/^https?:\/\//i.test(u)) return true;
    if (isBlockedHost(u)) return true;
    try {
      const p = (new URL(u).pathname || "").toLowerCase();
      if (/xmlrpc\.php|\/wp-json\/|\/wp-content\/|\/wp-includes\/|\/tg\/go|\/login\/?$|\/register\/?$|\/signup\/?$|\/feed\/?$|\/category\/|\/tag\/|\/genre\/|how-to-download/.test(p)) return true;
      if (/\.(?:js|css|png|jpg|jpeg|webp|gif|svg|ico|woff2?|ttf)$/.test(p)) return true;
    } catch (_) {
      return true;
    }
    return false;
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
    try { fn(JSON.parse(jsonStr || "{}")); } catch (_) { fn({ ok: false, status: 0 }); }
  };

  function nativeGetOnce(url, ref, ms, isBg) {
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
        }, ms || 7000);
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

  async function nativeGet(url, ref, ms, isBg) {
    let res = await nativeGetOnce(url, ref, ms || 7000, isBg);
    if (!isBg && !res.ok && (res.status === 0 || res.status === 408 || res.status >= 500)) {
      await sleep(220);
      res = await nativeGetOnce(url, ref, (ms || 7000) + 1500, false);
    }
    return res;
  }

  function verifyMediaOnce(url, ref, ms) {
    return probeQueue(function() {
      return new Promise(function(resolve) {
        if (!window.AndroidBridge || !window.AndroidBridge.verifyMediaAsync) {
          return resolve({ ok: false, status: 0, finalUrl: url, sizeStr: "", mime: "" });
        }
        const id = "v_" + (++seq) + "_" + Date.now();
        const timer = setTimeout(function() {
          if (vPending[id]) {
            delete vPending[id];
            resolve({ ok: false, status: 408, finalUrl: url, sizeStr: "", mime: "" });
          }
        }, ms || 6000);
        vPending[id] = function(res) { clearTimeout(timer); resolve(res || { ok: false, status: 0 }); };
        window.AndroidBridge.verifyMediaAsync(id, url, ref || "");
      });
    });
  }

  async function verifyMedia(url, ref, ms) {
    let res = await verifyMediaOnce(url, ref, ms || 6000);
    if (!res.ok && (res.status === 0 || res.status === 408 || res.status >= 500)) {
      await sleep(200);
      res = await verifyMediaOnce(url, ref, (ms || 6000) + 1500);
    }
    return res;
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
      const tid = setTimeout(function() { ctrl.abort(); }, 1800);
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
        if (/^https?:\/\//i.test(c.trim()) && !/greenmotors|gadgetsweb|taazabull|cryptoinsights/i.test(getHost(c.trim()))) return c.trim();
        let dec = safeAtob(c);
        for (const s of [c, dec, rot13(dec)]) {
          if (!s) continue;
          if (s.trim().startsWith("{")) {
            try {
              const obj = JSON.parse(s);
              if (obj && obj.o) {
                const u = safeAtob(obj.o) || obj.o;
                if (/^https?:\/\//i.test(u) && !/greenmotors|gadgetsweb|taazabull/i.test(getHost(u.trim()))) return u.trim();
              }
            } catch (_) {}
          }
          const hm = s.match(/https?:\/\/[^\s"'<>\\]+/i);
          if (hm && !/greenmotors|gadgetsweb|taazabull|cryptoinsights/i.test(getHost(hm[0]))) return hm[0];
        }
      }
    } catch (_) {}
    return "";
  }

  function decodeB64ParamUrl(u) {
    try {
      const parsed = new URL(u);
      if (/greenmotors|gadgetsweb|taazabull|cryptoinsights|pixel\.hubcloud/i.test(parsed.hostname)) return "";
      for (const k of ["r", "id", "url", "link"]) {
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
    if (/\ball\s+episodes?\b/i.test(str)) return 0;
    const m = String(str || "").match(/\b(?:episode|ep)\s*[-:#]?\s*(\d{1,3})\b/i);
    return m ? parseInt(m[1], 10) : 0;
  }

  function buildExtraTags(combo, quality, epNum, aText) {
    const tags = [];
    if (epNum > 0 && !/^EP\s/i.test(quality)) tags.push("EP " + epNum);
    if (/\b10bit\b/i.test(combo)) tags.push("10Bit");
    if (/\bhevc|x265\b/i.test(combo)) tags.push("HEVC");
    else if (/\bx264\b/i.test(combo)) tags.push("x264");
    if (/\bzip|pack|complete|batch\b/i.test(combo)) tags.push("Pack");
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
      if (pHref && /hdhub4u/i.test(getHost(pHref)) && !/\.(jpg|jpeg|png|webp)(\?|$)/i.test(pHref)) return;
      const fname = imgBaseName(src);
      if (poster && (src === poster || (posterFile && fname === posterFile))) return;
      seenImg.add(src);
      if (!poster) poster = src;
      else if (screenshots.length < 6) screenshots.push(src);
    });

    const links = [];
    const seenL = new Set();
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
      if (!href || !href.startsWith("http") || seenL.has(href) || isJunkUrl(href)) return;

      const aText = cleanT(el.textContent || "");
      if (junkLabelRe.test(aText)) return;
      if (/greenmotors|gadgetsweb|taazabull/i.test(getHost(href)) && href.indexOf("?id=") === -1) return;

      const parentT = el.parentElement ? cleanT(el.parentElement.textContent || "") : "";
      const safeParent = parentT.length <= 160 ? parentT : "";
      const combo = [aText, safeParent, ctxRaw].filter(Boolean).join(" | ");
      if (!hostRe.test(getHost(href)) && !/(480p|720p|1080p|2160p|4k|episode|ep\s*\d|download|pack|season|hubcloud|drive)/i.test(combo)) return;

      seenL.add(href);
      const localQ = detectQuality(aText + " " + safeParent);
      const localEp = detectEpisode(aText + " " + safeParent);
      const localSz = detectSize(aText + " " + safeParent);

      const isPack = /\b(?:zip|pack|complete|batch|full\s*season)\b/i.test(aText + " " + safeParent + " " + ctxRaw);
      const epNum = isPack ? 0 : (localEp || ctxEp);
      const isSingleEp = epNum > 0;

      let quality = localQ || (ctxQ && (!localEp || isPack) ? ctxQ : "") || (epNum ? ("EP " + epNum) : "");
      if (!quality) quality = isPack ? "Pack" : (aText || "Download").slice(0, 22);

      const size = localSz || ctxSz || "";
      const extra = buildExtraTags(combo, quality, epNum, aText);
      const label = (quality + (extra ? " • " + extra : "")).slice(0, 72);

      links.push({
        quality: quality,
        ep: epNum,
        isPack: isPack,
        isSingleEp: isSingleEp,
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
    const ck = "holo_m_v12_" + target.slice(-80);
    const cached = cGet(ck, 10000);
    if (cached && ((cached.links && cached.links.length) || cached.poster)) return cached;
    if (inflight[ck]) return inflight[ck];
    inflight[ck] = (async function() {
      try {
        const nr = await nativeGet(target, BASE + "/", 7500, isBg);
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
    const h = getHost(u);
    if (/hubcloud|gamerxyt/i.test(h)) return 1;
    if (/pixeldrain/i.test(h)) return 2;
    if (/vcloud|hubcdn/i.test(h)) return 3;
    if (/hblinks/i.test(h)) return 4;
    if (/greenmotors|gadgetsweb|taazabull/i.test(h)) return 5;
    if (/gdflix|hubdrive/i.test(h)) return 6;
    return 9;
  }

  function serverKind(u, tx) {
    const h = getHost(u);
    const s = (h + " " + (tx || "")).toLowerCase();
    if (/pixeldrain/.test(s)) return { key: "pd", label: "Pixeldrain Direct" };
    if (/\.r2\.dev|fsl|gigabytes|fcdn/.test(s)) return { key: "fsl", label: "FSLv2 Direct" };
    if (/storage\.googleapis\.com|zipdisk/.test(s)) return { key: "gcs", label: "Google Zip Direct" };
    if (/\.workers\.dev/.test(s)) return { key: "cf", label: "Fast Cloud Direct" };
    if (/googleusercontent/.test(s)) return { key: "goog", label: "Google Direct" };
    if (/10gbps|gpdl|hubcdn/.test(s)) return { key: "10g", label: "10Gbps Direct" };
    return { key: "dir_" + h.split(".")[0], label: "Direct Download" };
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
        if (seen.has(h) || isJunkUrl(h)) return;
        const host = getHost(h);
        if (/hblinks\./i.test(host)) return;
        const tx = cleanT(a.textContent || "");
        if (/hubcloud|vcloud|hubcdn|pixeldrain|hubdrive|gdflix|filepress|gdtot|gamerxyt|gofile|fastdl|drive|cloud/i.test(host + " " + tx)) {
          seen.add(h);
          out.push(h);
        }
      });
    } catch (_) {}
    out.sort(function(a, b) { return hostPriority(a) - hostPriority(b); });
    return out;
  }

  // ---- UNIVERSAL AUTO-VERIFIER: Probes EVERY mirror button & auto-unwraps HTML redirectors (10Gbps/HubCDN/etc.) ----
  function collectMirrorPageCandidates(html, fUrl) {
    const cands = [], seen = new Set();
    function add(u, tx, prio) {
      if (!u) return;
      let cleanU = String(u).replace(/&amp;/g, "&").trim();
      try { cleanU = new URL(cleanU, fUrl).href; } catch (_) {}
      if (isJunkUrl(cleanU)) return;
      if (/hubcloud\.php/i.test(cleanU) && cleanU === fUrl) return;
      const pdm = cleanU.match(/https?:\/\/pixeldrain\.(?:com|dev)\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
      if (pdm) {
        for (const dom of ["pixeldrain.dev", "pixeldrain.com"]) {
          const pu = "https://" + dom + "/api/file/" + pdm[1] + "?download";
          if (!seen.has(pu)) { seen.add(pu); cands.push({ url: pu, tx: tx || "Pixeldrain", prio: 1 }); }
        }
        return;
      }
      if (seen.has(cleanU)) return;
      seen.add(cleanU);
      cands.push({ url: cleanU, tx: tx || "", prio: prio || 5 });
    }

    // 1. All download-looking anchor buttons on the mirror page
    try {
      const pdoc = new DOMParser().parseFromString(html, "text/html");
      pdoc.querySelectorAll("a[href]").forEach(function(a) {
        const rawH = (a.getAttribute("href") || "").trim();
        if (!rawH || rawH.startsWith("#") || rawH.startsWith("javascript:")) return;
        const tx = cleanT(a.textContent || "");
        const cls = (a.getAttribute("class") || "") + " " + (a.getAttribute("id") || "");
        let abs = rawH;
        try { abs = new URL(rawH, fUrl).href; } catch (_) {}
        if (isJunkUrl(abs)) return;
        const h = getHost(abs);
        if (/how\s*to\s*download|watch\s*tutorial|copy\s*share|create\s*an\s*account|login/i.test(tx)) return;

        const isKnownDirect = /pixeldrain|googleusercontent|storage\.googleapis\.com|\.r2\.dev|\.workers\.dev|gigabytes|fsl/i.test(h) || /\.(?:mp4|mkv|zip)(?:\?|$)/i.test(abs);
        const isKnownRedir = /pixel\.hubcloud|hubcdn|gpdl|carnewz|cryptoinsights|fcdn|filebee|fastcloud|zfile/i.test(h);
        const isBtn = /\bbtn\b|\bvd\b|\bdownload\b/i.test(cls) || /(fsl|pixel|10gbps|zipdisk|direct|download\s*file|cloud|instant|server)/i.test(tx);

        if (isKnownDirect) add(abs, tx, 1);
        else if (isKnownRedir) add(abs, tx, 2);
        else if (isBtn) add(abs, tx, 3);
      });
    } catch (_) {}

    // 2. Regex sweep for direct binary hosts anywhere in HTML/scripts
    const directRe = /https?:\/\/(?:video-downloads\.googleusercontent\.com|storage\.googleapis\.com\/[^\s"'<>]+|[^\s"'<>]+?\.r2\.dev\/[^\s"'<>]+|[^\s"'<>]+?\.workers\.dev\/[^\s"'<>]+|pixeldrain\.(?:com|dev)\/(?:api\/file|u)\/[A-Za-z0-9_-]+)[^\s"'<>]*/gi;
    (html.match(directRe) || []).forEach(function(u) { add(u, "", 1); });

    cands.sort(function(a, b) { return a.prio - b.prio; });
    return cands.slice(0, 8);
  }

  async function unwrapHtmlRedirector(u, tx, ref) {
    try {
      const decParam = decodeB64ParamUrl(u);
      if (decParam && decParam !== u && !isJunkUrl(decParam)) return [{ url: decParam, tx: tx }];
      const r = await nativeGet(u, ref, 5000, false);
      if (!r.ok || !r.text) return [];
      const html = r.text;
      const fUrl = r.finalUrl || u;
      const found = [], seen = new Set();
      function push(x) {
        if (!x) return;
        let cu = String(x).replace(/&amp;/g, "&").trim();
        try { cu = new URL(cu, fUrl).href; } catch (_) {}
        if (!isJunkUrl(cu) && cu !== u && cu !== fUrl && !seen.has(cu)) {
          seen.add(cu);
          found.push({ url: cu, tx: tx });
        }
      }
      try {
        const doc = new DOMParser().parseFromString(html, "text/html");
        doc.querySelectorAll("a#vd[href], a#download[href], a.btn-success[href], a.btn-primary[href], a[href*='r2.dev'], a[href*='workers.dev'], a[href*='pixeldrain'], a[href*='googleapis.com'], a[href*='googleusercontent.com']").forEach(function(a) {
          push(a.getAttribute("href"));
        });
      } catch (_) {}
      const vm = html.match(/(?:var\s+(?:reurl|url|link)|location\.href|window\.location)\s*=\s*['"](https?:\/\/[^'"]+)['"]/i);
      if (vm) push(decodeB64ParamUrl(vm[1]) || vm[1]);
      const mm = html.match(/content=["']\d+;\s*url=(https?:\/\/[^"']+)["']/i);
      if (mm) push(mm[1]);
      const m2 = html.match(/https?:\/\/(?:video-downloads\.googleusercontent\.com|storage\.googleapis\.com\/[^\s"'<>]+|[^\s"'<>]+?\.r2\.dev\/[^\s"'<>]+|[^\s"'<>]+?\.workers\.dev\/[^\s"'<>]+|pixeldrain\.(?:com|dev)\/(?:api\/file|u)\/[A-Za-z0-9_-]+)[^\s"'<>]*/gi) || [];
      m2.forEach(push);
      return found.slice(0, 4);
    } catch (_) {
      return [];
    }
  }

  async function autoVerifyAndUnwrapList(cands, ref) {
    if (!cands || !cands.length) return [];
    const probed = await Promise.all(cands.map(async function(c) {
      const v = await verifyMedia(c.url, ref || "", 5500);
      return { cand: c, v: v };
    }));

    const verified = [], seenFinal = new Set(), seenKind = new Set();
    const htmlRedirs = [];

    function accept(v, tx) {
      if (!v || !v.ok || !v.finalUrl || isJunkUrl(v.finalUrl)) return;
      const fu = v.finalUrl;
      if (seenFinal.has(fu)) return;
      const sk = serverKind(fu, tx);
      if (seenKind.has(sk.key)) return;
      seenFinal.add(fu);
      seenKind.add(sk.key);
      const lbl = sk.label + (v.sizeStr ? (" • " + v.sizeStr) : "");
      verified.push({ label: lbl, url: fu, size: v.sizeStr || "" });
    }

    for (const item of probed) {
      if (item.v && item.v.ok) {
        accept(item.v, item.cand.tx);
      } else if (item.v && ((item.v.mime || "").indexOf("html") !== -1 || item.v.status === 200)) {
        htmlRedirs.push(item.cand);
      }
    }

    // Auto-unwrap any HTML redirector buttons (like Server : 10Gbps -> pixel.hubcloud.mov) if < 2 verified mirrors found
    if (verified.length < 2 && htmlRedirs.length > 0) {
      const unwrappedLists = await Promise.all(htmlRedirs.slice(0, 3).map(function(c) {
        return unwrapHtmlRedirector(c.url, c.tx, ref);
      }));
      const inner = [], seenIn = new Set();
      unwrappedLists.forEach(function(arr) {
        (arr || []).forEach(function(x) {
          let u = x.url;
          const pdm = u.match(/https?:\/\/pixeldrain\.(?:com|dev)\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
          if (pdm) u = "https://pixeldrain.dev/api/file/" + pdm[1] + "?download";
          if (!seenIn.has(u) && !seenFinal.has(u)) { seenIn.add(u); inner.push({ url: u, tx: x.tx }); }
        });
      });
      if (inner.length) {
        const probed2 = await Promise.all(inner.slice(0, 5).map(async function(c) {
          const v = await verifyMedia(c.url, ref || "", 5500);
          return { cand: c, v: v };
        }));
        for (const it of probed2) {
          if (it.v && it.v.ok) accept(it.v, it.cand.tx);
        }
      }
    }

    return verified.slice(0, 3);
  }

  function findNextHopFromPage(html, curUrl, fUrl) {
    // 1. Explicit JS redirect / var url (common on hubcloud.mov/drive & vcloud!)
    const jsMatches = [
      html.match(/var\s+(?:url|reurl|link)\s*=\s*['"](https?:\/\/[^'"]+)['"]/i),
      html.match(/location\.href\s*=\s*['"](https?:\/\/[^'"]+)['"]/i),
      html.match(/content=["']\d+;\s*url=(https?:\/\/[^"']+)["']/i),
    ];
    for (const jm of jsMatches) {
      if (jm && jm[1]) {
        const cand = jm[1].replace(/&amp;/g, "&").trim();
        if (!isJunkUrl(cand) && cand !== curUrl && cand !== fUrl) return cand;
      }
    }

    // 2. DOM buttons (catches gamerxyt.com/bgmi/, gamerxyt.com/hubcloud.php, #download, #vd, Generate Direct Download Link)
    try {
      const pdoc = new DOMParser().parseFromString(html, "text/html");
      const prioritySel = pdoc.querySelector("a#download[href], a#vd[href], a[href*='gamerxyt.com'], a[href*='hubcloud.php'], a[href*='carnewz.'], a[href*='cryptoinsights.']");
      if (prioritySel) {
        const h = new URL(prioritySel.getAttribute("href"), fUrl).href;
        if (!isJunkUrl(h) && h !== curUrl && h !== fUrl) return h;
      }
      const anchors = Array.from(pdoc.querySelectorAll("a[href]"));
      for (const a of anchors) {
        const rawH = (a.getAttribute("href") || "").trim().replace(/&amp;/g, "&");
        if (!rawH || rawH.startsWith("#") || rawH.startsWith("javascript:")) continue;
        let h = rawH;
        try { h = new URL(rawH, fUrl).href; } catch (_) {}
        if (isJunkUrl(h) || h === curUrl || h === fUrl) continue;
        const tx = cleanT(a.textContent || "");
        if (/generate\s+direct\s+download|direct\s+download\s+link|continue\s+to\s+download/i.test(tx)) return h;
      }
    } catch (_) {}

    // 3. Fallback regex for known next-hop domains (including gamerxyt.com/bgmi/!)
    const reList = [
      /https?:\/\/[^\s"'<>]*gamerxyt\.com\/[^\s"'<>]+/i,
      /https?:\/\/[^\s"'<>]+?\/hubcloud\.php[^\s"'<>]*/i,
      /https?:\/\/(?:hubcloud|vcloud|hubcdn)\.[a-z0-9.-]+\/(?:drive|video|file|dl|d|v)\/[^\s"'<>]+/i,
      /https?:\/\/hblinks\.[a-z0-9.-]+\/archives\/[^\s"'<>]+/i,
      /https?:\/\/(?:hubdrive|gdflix)\.[a-z0-9.-]+\/file\/[^\s"'<>]+/i,
    ];
    for (const rx of reList) {
      const m = html.match(rx);
      if (m && m[0]) {
        const cand = m[0].replace(/&amp;/g, "&").trim();
        if (!isJunkUrl(cand) && cand !== curUrl && cand !== fUrl) return cand;
      }
    }
    return "";
  }

  async function resolveNativeVerified(startUrl, depth) {
    const d = depth || 0;
    let cur = String(startUrl || "").replace(/&amp;/g, "&").trim();
    const b64u = decodeB64ParamUrl(cur);
    if (b64u) cur = b64u;
    let bestRef = cur;

    for (let hop = 0; hop < 7; hop++) {
      if (isJunkUrl(cur)) break;

      // Direct binary URL shortcut
      const curHost = getHost(cur);
      if (/\.(mp4|mkv|zip)(\?|$)/i.test(cur) || /googleusercontent\.com|storage\.googleapis\.com|pixeldrain\.(?:com|dev)|\.r2\.dev$|\.workers\.dev$/i.test(curHost)) {
        const pdm = cur.match(/https?:\/\/pixeldrain\.(?:com|dev)\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
        const testList = pdm
          ? [{ url: "https://pixeldrain.dev/api/file/" + pdm[1] + "?download", tx: "Pixeldrain" }, { url: "https://pixeldrain.com/api/file/" + pdm[1] + "?download", tx: "Pixeldrain" }]
          : [{ url: cur, tx: "Direct" }];
        return await autoVerifyAndUnwrapList(testList, bestRef);
      }

      let nr = await nativeGet(cur, bestRef, 6500, false);
      if (!nr.ok || !nr.text) break;
      let html = nr.text;
      let fUrl = nr.finalUrl || cur;
      bestRef = fUrl;
      const fHost = getHost(fUrl);

      // Cookie-reload gate (e.g. hubcdn.wiki)
      if (/location\.reload|document\.cookie/i.test(html) && html.length < 15000 && !/gamerxyt|hubcloud\.php|pixeldrain|fslv?2/i.test(html)) {
        const nr2 = await nativeGet(fUrl, fUrl, 5500, false);
        if (nr2.ok && nr2.text) { html = nr2.text; fUrl = nr2.finalUrl || fUrl; bestRef = fUrl; }
      }

      // 1. hblinks.lol hub -> race external hosts in 2 clean waves (tries up to 5 hosts!)
      if (d === 0 && /hblinks\./i.test(fHost)) {
        const hbLinks = extractHblinksExternalHosts(html, fUrl);
        if (!hbLinks.length) return [];
        const w1 = await firstWinner(hbLinks.slice(0, 2).map(function(u) { return resolveNativeVerified(u, 1); }));
        if (w1 && w1.length) return w1;
        if (hbLinks.length > 2) {
          const w2 = await firstWinner(hbLinks.slice(2, 5).map(function(u) { return resolveNativeVerified(u, 1); }));
          if (w2 && w2.length) return w2;
        }
        return [];
      }

      // 2. GreenMotors / GadgetsWeb / Taazabull mediator token decoder
      const gNext = decodeRedirectToken(html);
      if (gNext && gNext !== cur && gNext !== fUrl) {
        cur = gNext;
        bestRef = cur;
        continue;
      }

      // 3. Final mirror page (gamerxyt.com/bgmi/, gamerxyt.com/hubcloud.php, gdflix, or any page with FSL/10Gbps/Download File buttons)
      const isDriveIntermediate = /hubcloud\.[^/]+\/(?:drive|video)\//i.test(fUrl) && /generate\s+direct\s+download/i.test(html);
      const isMirrorPage = !isDriveIntermediate && (/gamerxyt\.|hubcloud\.php|gdflix\.|fslv?2|server\s*:\s*10gbps|pixelserver|zipdisk\s*server|download\s*file\s*\[/i.test(fUrl + " " + html));

      if (isMirrorPage) {
        const cands = collectMirrorPageCandidates(html, fUrl);
        if (cands.length > 0) {
          const verified = await autoVerifyAndUnwrapList(cands, bestRef);
          if (verified.length > 0) return verified;
        }
      }

      // 4. Advance to next hop (e.g. hubcloud.mov/drive/... -> gamerxyt.com/bgmi/...)
      const nxt = findNextHopFromPage(html, cur, fUrl);
      if (nxt) {
        cur = nxt;
        bestRef = cur;
        continue;
      }

      // 5. Last-chance direct scan on unknown host pages
      if (!isMirrorPage) {
        const lastCands = collectMirrorPageCandidates(html, fUrl);
        if (lastCands.length > 0) {
          const verified = await autoVerifyAndUnwrapList(lastCands, bestRef);
          if (verified.length > 0) return verified;
        }
      }
      break;
    }

    return [];
  }

  async function resolveSingleBucket(bk) {
    const cands = Array.isArray(bk && bk.cands) ? bk.cands : [];
    let dead = 0;

    // Check up to 15 candidates of this quality in parallel waves of 3 (never drops working links to Backup!)
    for (let i = 0; i < Math.min(cands.length, 15); i += 3) {
      const wave = cands.slice(i, i + 3);
      const win = await firstWinner(wave.map(function(lk) {
        return resolveNativeVerified(lk.url, 0).then(function(ms) {
          if (ms && ms.length) return { lk: lk, mirrors: ms };
          dead++;
          return null;
        });
      }));
      if (win) {
        const bestSz = win.lk.size || (win.mirrors[0] && win.mirrors[0].size) || "";
        return {
          ok: true,
          dead: dead,
          card: {
            quality: bk.quality || win.lk.quality || "Download",
            label: win.lk.label || bk.quality || "Download",
            extra: win.lk.extra || bk.extra || "",
            size: bestSz,
            url: win.lk.url,
            mirrors: win.mirrors
          }
        };
      }
    }

    return { ok: false, dead: dead || cands.length, card: null };
  }

  async function planLinksNative(mvUrl) {
    const target = normPostUrl(mvUrl);
    const ck = "holo_vt_v123_" + target.slice(-80);
    const cached = cGet(ck, 10000);
    if (cached && cached.top_links && cached.top_links.length) {
      return { cached: true, top_links: cached.top_links, backup_links: cached.backup_links || [], removed_dead: cached.removed_dead || 0 };
    }

    const kvKey = makeKvKey("vt121", target);
    const kvHit = await kvGet(kvKey);
    if (kvHit && kvHit.top_links && kvHit.top_links.length) {
      cSet(ck, kvHit);
      return { cached: true, top_links: kvHit.top_links, backup_links: kvHit.backup_links || [], removed_dead: kvHit.removed_dead || 0 };
    }

    const parsed = await fetchMovieNative(target, false);
    const all = (parsed && Array.isArray(parsed.links)) ? parsed.links : [];
    if (!all.length) return { cached: true, top_links: [], backup_links: [], removed_dead: 0 };

    const chosenIdx = new Set();
    const buckets = [];
const _holoSeriesEpCnt = new Set(all.filter(function(x){ return x && x.ep > 0; }).map(function(x){ return x.ep; })).size;
if (_holoSeriesEpCnt < 2) {


    for (const qKey of ["480p", "720p", "1080p", "4K"]) {
      let matches = [];
      all.forEach(function(lk, idx) {
        if (!chosenIdx.has(idx) && String(lk.quality || "").toLowerCase() === qKey.toLowerCase()) {
          const hasSize = lk.size ? 0 : 1;
          const isInstant = /\binstant\b/i.test((lk.extra || "") + " " + (lk.label || "")) ? 1 : 0;
          const packRank = lk.isPack ? 0 : (lk.isSingleEp ? 2 : 1);
          const hRank = /greenmotors|hblinks|hubcloud|gamerxyt|pixeldrain/i.test(getHost(lk.url)) ? 0 : 1;
          const sc = hasSize * 1000 + isInstant * 500 + packRank * 100 + hRank * 20 + (idx * 0.01);
          matches.push({ lk: lk, idx: idx, sc: sc });
        }
      });
      const nonEp = matches.filter(function(m) { return !m.lk.isSingleEp; });
      if (nonEp.length > 0) matches = nonEp;

      matches.sort(function(a, b) { return a.sc - b.sc; });
      if (matches.length) {
        const pick = matches.slice(0, 15);
        chosenIdx.add(pick[0].idx);
        buckets.push({
          id: "q_" + qKey.toLowerCase(),
          quality: qKey,
          extra: pick[0].lk.extra || "",
          size: pick[0].lk.size || "",
          cands: pick.map(function(p) { return p.lk; })
        });
      }
    }

    
}
if (buckets.length < 2) {
      const epMap = {};
      all.forEach(function(lk, idx) {
        if (!chosenIdx.has(idx) && lk.ep > 0) {
          if (!epMap[lk.ep]) epMap[lk.ep] = [];
          epMap[lk.ep].push({ lk: lk, idx: idx, sc: hostPriority(lk.url) });
        }
      });
      Object.keys(epMap).map(Number).sort(function(a, b) { return a - b; }).slice(0, 30).forEach(function(ep) {
        const list = epMap[ep].sort(function(a, b) { return a.sc - b.sc; });
        const pick = list.slice(0, 3);
        pick.forEach(function(p) { chosenIdx.add(p.idx); });
        buckets.push({
          id: "ep_" + ep,
          quality: "EP " + ep,
          extra: pick[0].lk.extra || ("EPISODE " + ep),
          size: pick[0].lk.size || "",
          cands: pick.map(function(p) { return p.lk; })
        });
      });
    }

    if (buckets.length < 2) {
      for (let i = 0; i < all.length && buckets.length < 5; i++) {
        if (!chosenIdx.has(i)) {
          chosenIdx.add(i);
          buckets.push({
            id: "f_" + i,
            quality: all[i].quality || "Download",
            extra: all[i].extra || "",
            size: all[i].size || "",
            cands: [all[i]]
          });
        }
      }
    }

    const backup_links = all.filter(function(_, idx) { return !chosenIdx.has(idx); });
    return { cached: false, target: target, buckets: buckets, backup_links: backup_links };
  }

  async function fetchLivePage(pg, isBg) {
    const ck = "holo_p_v12_" + pg;
    const cached = cGet(ck, 10000);
    if (cached && cached.length >= 10) return cached;
    if (inflight[ck]) return inflight[ck];
    inflight[ck] = (async function() {
      try {
        const u = pg <= 1 ? (BASE + "/") : (BASE + "/page/" + pg + "/");
        const nr = await nativeGet(u, BASE + "/", 7500, isBg);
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
    if (pg < 12) setTimeout(function() { fetchLivePage(pg + 1, true).catch(function(){}); }, 700);
    if (Array.isArray(items) && items.length) {
      items.slice(0, 4).forEach(function(it, idx) {
        if (it.img) { try { var im = new Image(); im.src = it.img; } catch (_) {} }
        if (it.url) setTimeout(function() { fetchMovieNative(it.url, true).catch(function(){}); }, 900 + idx * 400);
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
        const ck = "holo_s_v12_" + q.toLowerCase();
        const cached = cGet(ck, 10000);
        if (cached && cached.length) return mkJson({ q: q, items: cached });
        const su = SRCH + "?q=" + encodeURIComponent(q) + "&query_by=post_title&sort_by=sort_by_date:desc&limit=24&highlight_fields=none&use_cache=true&page=1";
        const nr = await nativeGet(su, BASE + "/", 7500, false);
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
        const ck = "holo_p_v12_" + pg;
        const cached = cGet(ck, 10000);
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

      if (u.pathname === "/api/plan_links") {
        const mv = (u.searchParams.get("url") || "").trim();
        if (mv.startsWith("http")) return mkJson(await planLinksNative(mv));
        return mkJson({ cached: true, top_links: [], backup_links: [], removed_dead: 0 });
      }

      if (u.pathname === "/api/verify_bucket") {
        let bk = {};
        try { bk = JSON.parse((init && init.body) || "{}"); } catch (_) {}
        return mkJson(await resolveSingleBucket(bk));
      }

      if (u.pathname === "/api/save_verified") {
        try {
          const d = JSON.parse((init && init.body) || "{}");
          if (d && d.url && Array.isArray(d.top_links) && d.top_links.length) {
            const target = normPostUrl(d.url);
            const saveObj = {
              top_links: d.top_links,
              backup_links: d.backup_links || [],
              removed_dead: d.removed_dead || 0
            };
            cSet("holo_vt_v123_" + target.slice(-80), saveObj);
            kvPut(makeKvKey("vt121", target), saveObj);
          }
        } catch (_) {}
        return mkJson({ ok: true });
      }

      if (u.pathname === "/api/resolve") {
        const ru = (u.searchParams.get("url") || "").trim();
        if (!ru.startsWith("http")) return mkJson({ mirrors: [] });
        const ck = "holo_r_v12_" + ru.slice(-80);
        const cached = cGet(ck, 15000);
        if (cached && cached.length) return mkJson({ mirrors: cached });
        const mirrors = await resolveNativeVerified(ru, 0);
        if (mirrors.length) cSet(ck, mirrors);
        return mkJson({ mirrors: mirrors });
      }
    } catch (_) {}
    return origFetch(input, init);
  };
})();
