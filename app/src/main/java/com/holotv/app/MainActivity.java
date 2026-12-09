package com.holotv.app;

import java.util.ArrayList;
import android.speech.RecognizerIntent;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.CookiePolicy;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    private WebView _holoVoiceWv;

    private static final String APP_URL = "https://holo-dl.raw002496.workers.dev";
    private static final String UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36";

    private final ExecutorService priorityPool = Executors.newFixedThreadPool(16);
    private final ExecutorService bgPool = Executors.newFixedThreadPool(4);
    private final ExecutorService proxyPool = Executors.newCachedThreadPool();

    private ServerSocket proxyServer;
    private volatile int proxyPort = 0;
    private volatile boolean proxyRunning = false;

    private WebView webView;
    private FrameLayout rootLayout;
    private ProgressBar progressBar;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;

    private void startLocalProxy() {
        CountDownLatch latch = new CountDownLatch(1);
        Thread acceptThread = new Thread(() -> {
            try {
                proxyServer = new ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"));
                proxyPort = proxyServer.getLocalPort();
                proxyRunning = true;
                latch.countDown();
                while (proxyRunning && !proxyServer.isClosed()) {
                    Socket sock = proxyServer.accept();
                    proxyPool.execute(() -> handleProxyClient(sock));
                }
            } catch (Exception ignored) {
                latch.countDown();
            }
        }, "HoloLocalProxy");
        acceptThread.setDaemon(true);
        acceptThread.start();
        try { latch.await(1200, TimeUnit.MILLISECONDS); } catch (Exception ignored) {}
    }

    private Map<String, String> parseQuery(String q) {
        Map<String, String> map = new HashMap<>();
        if (q == null || q.isEmpty()) return map;
        for (String pair : q.split("&")) {
            int eq = pair.indexOf('=');
            try {
                if (eq > 0) {
                    map.put(URLDecoder.decode(pair.substring(0, eq), "UTF-8"),
                            URLDecoder.decode(pair.substring(eq + 1), "UTF-8"));
                }
            } catch (Exception ignored) {}
        }
        return map;
    }

    private int findStripOffset(byte[] buf, int len) {
        if (len < 200) return 0;
        boolean isPng = (buf[0] == (byte) 0x89 && buf[1] == 'P' && buf[2] == 'N' && buf[3] == 'G');
        boolean isJpg = (buf[0] == (byte) 0xFF && buf[1] == (byte) 0xD8 && buf[2] == (byte) 0xFF);
        boolean isGif = (buf[0] == 'G' && buf[1] == 'I' && buf[2] == 'F' && buf[3] == '8');
        boolean isRiff = (buf[0] == 'R' && buf[1] == 'I' && buf[2] == 'F' && buf[3] == 'F');
        if (!isPng && !isJpg && !isGif && !isRiff) return 0;

        int limit = Math.min(len - 189, 4096);
        for (int i = 4; i < limit; i++) {
            if ((buf[i] & 0xFF) == 0x47 && (buf[i + 188] & 0xFF) == 0x47) return i;
        }
        byte[][] markers = {{'f','t','y','p'}, {'s','t','y','p'}, {'m','o','o','f'}, {'I','D','3'}};
        int[] backs = {4, 4, 4, 0};
        for (int m = 0; m < markers.length; m++) {
            byte[] mk = markers[m];
            int maxStart = Math.min(len - mk.length, 4096);
            for (int i = 4; i <= maxStart; i++) {
                boolean match = true;
                for (int j = 0; j < mk.length; j++) {
                    if (buf[i + j] != mk[j]) { match = false; break; }
                }
                if (match && i >= backs[m]) return i - backs[m];
            }
        }
        return 0;
    }

    private String wrapProxyUrl(String absUrl, String ref) {
        try {
            String low = absUrl.toLowerCase(Locale.US);
            String ep = (low.contains(".m3u8") || low.contains("master.txt") || low.contains("playlist") || low.contains("chunklist")) ? "/hls" : "/seg";
            return "http://127.0.0.1:" + proxyPort + ep
                + "?u=" + URLEncoder.encode(absUrl, "UTF-8")
                + "&ref=" + URLEncoder.encode(ref == null ? "" : ref, "UTF-8");
        } catch (Exception e) {
            return absUrl;
        }
    }

    private String rewriteM3u8(String body, String baseUrl, String ref) {
        StringBuilder sb = new StringBuilder(body.length() + 512);
        Pattern uriPat = Pattern.compile("URI=\"([^\"]+)\"");
        for (String raw : body.split("\\r?\\n")) {
            String line = raw.trim();
            if (line.isEmpty()) { sb.append("\n"); continue; }
            if (line.startsWith("#")) {
                if (line.contains("URI=\"")) {
                    Matcher m = uriPat.matcher(line);
                    StringBuffer outLine = new StringBuffer();
                    while (m.find()) {
                        String u = m.group(1);
                        try { u = new URL(new URL(baseUrl), u).toString(); } catch (Exception ignored) {}
                        m.appendReplacement(outLine, Matcher.quoteReplacement("URI=\"" + wrapProxyUrl(u, ref) + "\""));
                    }
                    m.appendTail(outLine);
                    sb.append(outLine).append("\n");
                } else {
                    sb.append(line).append("\n");
                }
            } else {
                String abs = line;
                try { abs = new URL(new URL(baseUrl), line).toString(); } catch (Exception ignored) {}
                sb.append(wrapProxyUrl(abs, ref)).append("\n");
            }
        }
        return sb.toString();
    }

    private void sendSimple(OutputStream out, int code, String text) {
        try {
            byte[] b = text.getBytes(StandardCharsets.UTF_8);
            String hdr = "HTTP/1.1 " + code + " OK\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nContent-Type: text/plain\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n";
            out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
            out.write(b);
            out.flush();
        } catch (Exception ignored) {}
    }

    private void handleProxyClient(Socket sock) {
        HttpURLConnection conn = null;
        try {
            sock.setSoTimeout(15000);
            BufferedReader br = new BufferedReader(new InputStreamReader(sock.getInputStream(), StandardCharsets.ISO_8859_1));
            OutputStream out = sock.getOutputStream();
            String reqLine = br.readLine();
            if (reqLine == null || reqLine.isEmpty()) return;
            String[] parts = reqLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String fullPath = parts[1];

            String rangeHdr = null;
            String hLine;
            while ((hLine = br.readLine()) != null && !hLine.isEmpty()) {
                if (hLine.toLowerCase(Locale.US).startsWith("range:")) rangeHdr = hLine.substring(6).trim();
            }
            if ("OPTIONS".equalsIgnoreCase(method)) { sendSimple(out, 204, ""); return; }

            int qIdx = fullPath.indexOf('?');
            String path = qIdx >= 0 ? fullPath.substring(0, qIdx) : fullPath;
            Map<String, String> qs = parseQuery(qIdx >= 0 ? fullPath.substring(qIdx + 1) : "");
            String target = qs.get("u");
            String ref = qs.get("ref");
            if (target == null || !target.startsWith("http")) { sendSimple(out, 400, "bad url"); return; }

            String cur = target, finalUrl = target;
            int st = 0;
            for (int hop = 0; hop < 5; hop++) {
                conn = (HttpURLConnection) new URL(cur).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(7000);
                conn.setReadTimeout(14000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Accept", "*/*");
                if (ref != null && !ref.isEmpty()) {
                    conn.setRequestProperty("Referer", ref);
                    try { URL ru = new URL(ref); conn.setRequestProperty("Origin", ru.getProtocol() + "://" + ru.getHost()); } catch (Exception ignored) {}
                }
                if (rangeHdr != null && !"/hls".equals(path)) conn.setRequestProperty("Range", rangeHdr);
                st = conn.getResponseCode();
                if (st == 301 || st == 302 || st == 303 || st == 307 || st == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null || loc.isEmpty()) break;
                    cur = new URL(new URL(cur), loc).toString();
                    finalUrl = cur;
                    continue;
                }
                finalUrl = conn.getURL().toString();
                break;
            }
            if (conn == null || st < 200 || st >= 400) { sendSimple(out, st > 0 ? st : 502, "upstream fail"); return; }

            if ("/hls".equals(path)) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                try (InputStream is = conn.getInputStream()) {
                    byte[] buf = new byte[16384]; int n;
                    while ((n = is.read(buf)) != -1) baos.write(buf, 0, n);
                }
                String body = baos.toString("UTF-8");
                String rewritten = body.contains("#EXTM3U") ? rewriteM3u8(body, finalUrl, ref) : body;
                byte[] resBytes = rewritten.getBytes(StandardCharsets.UTF_8);
                String hdr = "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: application/vnd.apple.mpegurl\r\nCache-Control: no-cache\r\nContent-Length: " + resBytes.length + "\r\nConnection: close\r\n\r\n";
                out.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                out.write(resBytes);
                out.flush();
                return;
            }

            try (InputStream is = conn.getInputStream()) {
                byte[] firstBuf = new byte[4096];
                int firstLen = 0;
                while (firstLen < firstBuf.length) {
                    int n = is.read(firstBuf, firstLen, firstBuf.length - firstLen);
                    if (n == -1) break;
                    firstLen += n;
                }
                int stripOff = findStripOffset(firstBuf, firstLen);
                String ct = conn.getContentType();
                if (ct == null || ct.isEmpty() || ct.toLowerCase(Locale.US).startsWith("image/") || stripOff > 0) ct = "video/mp2t";
                StringBuilder hdr = new StringBuilder();
                hdr.append("HTTP/1.1 ").append(stripOff > 0 ? 200 : st).append(st == 206 && stripOff == 0 ? " Partial Content\r\n" : " OK\r\n");
                hdr.append("Access-Control-Allow-Origin: *\r\nContent-Type: ").append(ct).append("\r\n");
                if (stripOff == 0) {
                    long cl = conn.getContentLengthLong();
                    if (cl > 0) hdr.append("Content-Length: ").append(cl).append("\r\n");
                    String cr = conn.getHeaderField("Content-Range");
                    if (cr != null && !cr.isEmpty()) hdr.append("Content-Range: ").append(cr).append("\r\n");
                }
                hdr.append("Connection: close\r\n\r\n");
                out.write(hdr.toString().getBytes(StandardCharsets.ISO_8859_1));
                if (firstLen > stripOff) out.write(firstBuf, stripOff, firstLen - stripOff);
                byte[] buf = new byte[16384]; int n;
                while ((n = is.read(buf)) != -1) out.write(buf, 0, n);
                out.flush();
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
            try { sock.close(); } catch (Exception ignored) {}
        }
    }

    private String formatBytes(long bytes) {
        if (bytes <= 0) return "";
        if (bytes >= 1073741824L) return String.format(Locale.US, "%.2f GB", bytes / 1073741824.0);
        return String.format(Locale.US, "%d MB", Math.max(1L, Math.round(bytes / 1048576.0)));
    }

    private boolean hasVideoMagic(byte[] b, int len) {
        if (len < 8) return false;
        if ((b[0] & 0xFF) == 0x1A && (b[1] & 0xFF) == 0x45 && (b[2] & 0xFF) == 0xDF && (b[3] & 0xFF) == 0xA3) return true;
        if (b[4] == 'f' && b[5] == 't' && b[6] == 'y' && b[7] == 'p') return true;
        if (b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F') return true;
        if ((b[0] & 0xFF) == 0x47) return true;
        if (b[0] == 'P' && b[1] == 'K' && b[2] == 3 && b[3] == 4) return true;
        return false;
    }

    private void runFetchTask(ExecutorService pool, final String reqId, final String urlStr, final String referer) {
        pool.execute(() -> {
            String body = "", finalUrl = urlStr;
            int status = 0;
            HttpURLConnection conn = null;
            try {
                String cur = urlStr;
                for (int hop = 0; hop < 6; hop++) {
                    conn = (HttpURLConnection) new URL(cur).openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(5500);
                    conn.setReadTimeout(7500);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("Connection", "keep-alive");
                    conn.setRequestProperty("User-Agent", UA);
                    if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
                    status = conn.getResponseCode();
                    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null || loc.isEmpty()) break;
                        cur = new URL(new URL(cur), loc).toString();
                        finalUrl = cur;
                        continue;
                    }
                    finalUrl = conn.getURL().toString();
                    InputStream is = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
                    if (is != null) {
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        byte[] buf = new byte[16384];
                        int n, total = 0;
                        while ((n = is.read(buf)) != -1) {
                            baos.write(buf, 0, n);
                            total += n;
                            if (total > 750000) break;
                        }
                        is.close();
                        body = baos.toString("UTF-8");
                    }
                    break;
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
            final int fStatus = status;
            final String fUrl = finalUrl;
            final String b64 = Base64.encodeToString(body.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            runOnUiThread(() -> webView.evaluateJavascript(
                "window.__mb3NativeCb && window.__mb3NativeCb(" + JSONObject.quote(reqId) + "," + fStatus + "," + JSONObject.quote(fUrl) + "," + JSONObject.quote(b64) + ");",
                null
            ));
        });
    }

    private JSONObject probeOnce(String urlStr, String referer) {
        JSONObject o = new JSONObject();
        boolean ok = false;
        String finalUrl = urlStr, mime = "", sizeStr = "";
        int lastStatus = 0;
        long totalBytes = -1L;
        HttpURLConnection conn = null;
        try {
            String cur = urlStr;
            for (int hop = 0; hop < 6; hop++) {
                conn = (HttpURLConnection) new URL(cur).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(6000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("Connection", "keep-alive");
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Range", "bytes=0-63");
                if (referer != null && !referer.isEmpty()) conn.setRequestProperty("Referer", referer);
                lastStatus = conn.getResponseCode();
                if (lastStatus == 301 || lastStatus == 302 || lastStatus == 303 || lastStatus == 307 || lastStatus == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null || loc.isEmpty()) break;
                    cur = new URL(new URL(cur), loc).toString();
                    finalUrl = cur;
                    continue;
                }
                finalUrl = conn.getURL().toString();
                if (lastStatus != 200 && lastStatus != 206) break;

                String ct = conn.getContentType();
                mime = ct == null ? "" : ct.toLowerCase(Locale.US);
                String cd = conn.getHeaderField("Content-Disposition");
                String cdLow = cd == null ? "" : cd.toLowerCase(Locale.US);
                String cr = conn.getHeaderField("Content-Range");
                if (cr != null && cr.contains("/")) {
                    try {
                        String tot = cr.substring(cr.lastIndexOf('/') + 1).trim();
                        if (!"*".equals(tot)) totalBytes = Long.parseLong(tot);
                    } catch (Exception ignored) {}
                }
                if (totalBytes <= 0) totalBytes = conn.getContentLengthLong();

                byte[] head = new byte[32];
                int n = 0;
                InputStream is = conn.getInputStream();
                if (is != null) { n = is.read(head); is.close(); }

                boolean isHtmlOrText = mime.contains("text/html") || mime.contains("text/plain")
                    || mime.contains("application/json") || mime.contains("text/xml")
                    || mime.contains("image/") || mime.contains("javascript") || mime.contains("text/css");
                if (!isHtmlOrText && n > 0) {
                    String headStr = new String(head, 0, Math.min(n, 24), StandardCharsets.ISO_8859_1).toLowerCase(Locale.US).trim();
                    if (headStr.startsWith("<!doctype") || headStr.startsWith("<html") || headStr.startsWith("<head") || headStr.startsWith("<script")) {
                        isHtmlOrText = true;
                    }
                }

                boolean magic = hasVideoMagic(head, n);
                boolean looksMedia = mime.startsWith("video/")
                    || mime.contains("octet-stream") || mime.contains("force-download")
                    || mime.contains("matroska") || mime.contains("mp4") || mime.contains("zip")
                    || mime.contains("x-download") || cdLow.contains("attachment")
                    || cdLow.contains(".mkv") || cdLow.contains(".mp4") || cdLow.contains(".zip") || magic;

                boolean bigEnough = (totalBytes >= 5000000L)
                    || (totalBytes < 0 && (magic || mime.startsWith("video/") || cdLow.contains(".mkv") || cdLow.contains(".mp4") || cdLow.contains("attachment")));
                if (!isHtmlOrText && looksMedia && bigEnough) {
                    ok = true;
                    if (totalBytes >= 5000000L) sizeStr = formatBytes(totalBytes);
                }
                break;
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        try {
            o.put("ok", ok);
            o.put("status", lastStatus);
            o.put("finalUrl", finalUrl);
            o.put("sizeStr", sizeStr);
            o.put("mime", mime);
        } catch (Exception ignored) {}
        return o;
    }

    public class Bridge {
        @JavascriptInterface
        public void startVoiceSearch() {
            MainActivity.this.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN");
                        i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Movie ya series ka naam bolo...");
                        MainActivity.this.startActivityForResult(i, 9101);
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public String getProxyBase() { return proxyPort > 0 ? ("http://127.0.0.1:" + proxyPort) : ""; }

        @JavascriptInterface
        public String getAppVersion() { return "11.0"; }

        @JavascriptInterface
        public float getSystemVolume() {
            try {
                AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
                if (am != null) {
                    int max = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
                    return (float) am.getStreamVolume(AudioManager.STREAM_MUSIC) / (float) max;
                }
            } catch (Exception ignored) {}
            return 0.7f;
        }

        @JavascriptInterface
        public void setSystemVolume(final float level) {
            try {
                AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
                if (am != null) {
                    int max = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
                    int clamped = Math.round(Math.max(0f, Math.min(1f, level)) * max);
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, clamped, 0);
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public float getSystemBrightness() {
            try {
                float cur = getWindow().getAttributes().screenBrightness;
                if (cur >= 0f) return Math.max(0.05f, Math.min(1f, cur));
                int sys = Settings.System.getInt(getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 128);
                return Math.max(0.05f, Math.min(1f, sys / 255f));
            } catch (Exception ignored) {}
            return 0.6f;
        }

        @JavascriptInterface
        public void setSystemBrightness(final float level) {
            final float clamped = Math.max(0.05f, Math.min(1f, level));
            runOnUiThread(() -> {
                try {
                    WindowManager.LayoutParams lp = getWindow().getAttributes();
                    lp.screenBrightness = clamped;
                    getWindow().setAttributes(lp);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
public void openExternal(String url) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void playDirectVideo(String url, String title) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(Uri.parse(url), "video/*");
                    if (title != null && !title.isEmpty()) i.putExtra("title", title);
                    startActivity(Intent.createChooser(i, "Play Video"));
                } catch (Exception e) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void fetchAsync(final String reqId, final String urlStr, final String referer) {
            runFetchTask(priorityPool, reqId, urlStr, referer);
        }

        @JavascriptInterface
        public void fetchBgAsync(final String reqId, final String urlStr, final String referer) {
            runFetchTask(bgPool, reqId, urlStr, referer);
        }

        @JavascriptInterface
        public void verifyMediaAsync(final String reqId, final String urlStr, final String referer) {
            priorityPool.execute(() -> {
                JSONObject res = probeOnce(urlStr, "");
                if (!res.optBoolean("ok", false) && res.optInt("status", 0) == 403 && referer != null && !referer.isEmpty()) {
                    res = probeOnce(urlStr, referer);
                }
                final String fJson = res.toString();
                runOnUiThread(() -> webView.evaluateJavascript(
                    "window.__mb3VerifyCb && window.__mb3VerifyCb(" + JSONObject.quote(reqId) + "," + JSONObject.quote(fJson) + ");",
                    null
                ));
            });
        }
    }

    private void applyLightBars() {
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        w.setStatusBarColor(Color.WHITE);
        w.setNavigationBarColor(Color.WHITE);
        int flags = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        w.getDecorView().setSystemUiVisibility(flags);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        System.setProperty("http.keepAlive", "true");
        System.setProperty("http.maxConnections", "24");
        CookieHandler.setDefault(new java.net.CookieManager(null, CookiePolicy.ACCEPT_ALL));

        startLocalProxy();
        applyLightBars();

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.WHITE);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.WHITE);
        rootLayout.addView(webView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setIndeterminate(true);
        rootLayout.addView(progressBar, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 8));

        setContentView(rootLayout);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setUserAgentString(s.getUserAgentString() + " HoloTVAPK/11.0");

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        _holoVoiceWv = webView;
        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                progressBar.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String u = req.getUrl().toString();
                if (u.startsWith("tg:") || u.contains("t.me/") || u.startsWith("intent:") || u.startsWith("whatsapp:")) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); } catch (Exception ignored) {}
                    return true;
                }
                return false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    String html = "<html><body style='background:#ffffff;color:#0f172a;font-family:sans-serif;text-align:center;padding:40% 20px;'>"
                        + "<h2>Connection Issue</h2>"
                        + "<p style='color:#64748b'>Internet check karein ya retry dabain.</p>"
                        + "<button onclick=\"location.href='" + APP_URL + "'\" style='background:#0f172a;color:#fff;border:none;padding:12px 28px;border-radius:10px;font-size:16px;font-weight:700;'>Retry</button>"
                        + "</body></html>";
                    view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) { callback.onCustomViewHidden(); return; }
                customView = view;
                customViewCallback = callback;
                rootLayout.addView(customView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                webView.setVisibility(View.GONE);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                rootLayout.removeView(customView);
                customView = null;
                if (customViewCallback != null) customViewCallback.onCustomViewHidden();
                webView.setVisibility(View.VISIBLE);
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                try {
                    WindowManager.LayoutParams lp = getWindow().getAttributes();
                    lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                    getWindow().setAttributes(lp);
                } catch (Exception ignored) {}
                applyLightBars();
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {}
        });

        webView.loadUrl(APP_URL);
    }

    @Override
    protected void onDestroy() {
        proxyRunning = false;
        try { if (proxyServer != null) proxyServer.close(); } catch (Exception ignored) {}
        priorityPool.shutdownNow();
        bgPool.shutdownNow();
        proxyPool.shutdownNow();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (customView != null) {
            webView.getWebChromeClient().onHideCustomView();
        } else if (webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == 9101 && resultCode == Activity.RESULT_OK && data != null) {
            ArrayList<String> res = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (res != null && !res.isEmpty() && _holoVoiceWv != null) {
                String safe = res.get(0).replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ");
                _holoVoiceWv.evaluateJavascript("window.__holoOnVoiceResult && window.__holoOnVoiceResult('" + safe + "');", null);
            }
            return;
        }

        super.onActivityResult(requestCode, resultCode, data);
}
}
