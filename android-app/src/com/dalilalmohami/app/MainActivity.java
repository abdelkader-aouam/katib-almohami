package com.dalilalmohami.app;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.view.View;
import android.os.Handler;
import android.os.Looper;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String HOME = "https://dalil-almohami.vercel.app/";
    private static final int FILE_CHOOSER = 1001;
    private WebView web;
    private boolean swUpdateTried = false;
    private ValueCallback<Uri[]> fileCallback;
    private LinearLayout errorBox;

    /* شاشة mahakim الداخلية: الكاتب كيختار المحكمة وكيدخل الكابتشا بيدو،
       والابليكاسيو كتقرا غير النص المعروض ملي تظهر النتيجة وكترجع بيه
       للسيت كاقتراح. ما كاين حتى تجاوز للكابتشا ولا طلبات آلية. */
    /* الرابط الصحيح بلا # — الرابط بالهاش كيرجع للرئيسية ولا بيضاء */
    private static final String MAHAKIM = "https://www.mahakim.ma/suivi/dossier-suivi";
    private WebView mahakimWeb;
    private LinearLayout mahakimBox;
    private LinearLayout mahakimStatus;
    private TextView mahakimStatusText;
    private Button mahakimRetry;
    private Button mahakimBrowser;
    private Button mahakimTake;
    private int mahakimLoadGeneration = 0;
    private boolean mahakimContentSeen = false;
    private boolean mahakimFormSeen = false;
    private boolean mahakimLoadFailed = false;
    private boolean mahakimRootRecoveryTried = false;
    private boolean mahakimBrowserFallbackOpened = false;
    private int mahakimProgress = 0;
    private String mahakimDiagnostic = "";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private int pendingCaseId = -1;
    private String pendingSeq = "", pendingCode = "", pendingYear = "", pendingFull = "";
    private String lastSeenText = "";
    private boolean mahakimOpen = false;

    /* تحديث الابليكاسيو: عند الفتح كنتحققو من version.json في السيت،
       إلا كانت نسخة أجدد كنزّلو APK في الخلفية وكنوريو زر واحد «حدّث دابا».
       أندرويد كيطلب موافقة المستخدم على التثبيت مرة وحدة (بلا Play Store
       ما كاينش تثبيت صامت)، ولكن ما خاصوش يقلب ولا ينزّل بيدو. */
    private static final String VERSION_URL = "https://dalil-almohami.vercel.app/version.json";
    private LinearLayout updateBox;
    private TextView updateMsg;
    private Button updateBtn;
    private long updateDownloadId = -1;
    private int pendingVersionCode = 0;
    private BroadcastReceiver downloadReceiver;

    public class DalilBridge {
        @JavascriptInterface
        public void fetchMahakim(int caseId, String seq, String code, String year, String full) {
            runOnUiThread(() -> openMahakim(caseId, seq, code, year, full));
        }
        /* bridge عام: السيت يقدر يعرف نسخة الابليكاسيو ويطلب فحص التحديث،
           باش الميزات الجديدة تدار في السيت ماشي في APK */
        @JavascriptInterface
        public int appVersionCode() { return currentVersionCode(); }
        @JavascriptInterface
        public void checkUpdate() { runOnUiThread(() -> checkForUpdate()); }
        /* تنبيهات الجلسات: السيت كيصيفط الجلسات الجاية وإعدادات التنبيه،
           والابليكاسيو كتجدولها محلياً (نهار قبل + صباح الجلسة) */
        @JavascriptInterface
        public void scheduleReminders(String json) {
            runOnUiThread(() -> {
                ReminderScheduler.schedule(MainActivity.this, json);
                maybeRequestNotificationPermission();
            });
        }
        @JavascriptInterface
        public String notificationStatus() {
            if (Build.VERSION.SDK_INT < 33) return "granted";
            return checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                == android.content.pm.PackageManager.PERMISSION_GRANTED
                ? "granted" : "denied";
        }
        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> maybeRequestNotificationPermission(true));
        }
    }

    private void maybeRequestNotificationPermission() {
        maybeRequestNotificationPermission(false);
    }

    private void maybeRequestNotificationPermission(boolean force) {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        SharedPreferences prefs = getSharedPreferences("reminders", MODE_PRIVATE);
        if (!force && prefs.getBoolean("notifAsked", false)) return;
        prefs.edit().putBoolean("notifAsked", true).apply();
        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 2001);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#1b3a5c"));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        /* التطبيق خدام غير بالإنترنت: بلا كاش باش أي ديزاين جديد يوصل نيشان
           وما يبقاش التيليفون شاد النسخة القديمة */
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                if (host.equals("dalil-almohami.vercel.app")) return false;
                // الروابط الخارجية (محاكم، واتساب، اتصال) تتفتح برا الابليكاسيو
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) { }
                return true;
            }
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) errorBox.setVisibility(View.VISIBLE);
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                errorBox.setVisibility(View.GONE);
                CookieManager.getInstance().flush();
                /* فرض تحديث الـService Worker مرة وحدة في كل فتح، باش ما يبقاش
                   شاد ملفات الديزاين القديم */
                if (!swUpdateTried && url != null && url.startsWith(HOME)) {
                    swUpdateTried = true;
                    view.evaluateJavascript(
                        "if('serviceWorker' in navigator){navigator.serviceWorker.getRegistration()"
                        + ".then(function(r){if(r)r.update();}).catch(function(){});}", null);
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, FILE_CHOOSER);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        web.setDownloadListener((url, ua, cd, mime, len) -> {
            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
            catch (Exception ignored) { }
        });

        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        errorBox = new LinearLayout(this);
        errorBox.setOrientation(LinearLayout.VERTICAL);
        errorBox.setGravity(android.view.Gravity.CENTER);
        errorBox.setBackgroundColor(Color.parseColor("#1b3a5c"));
        errorBox.setVisibility(View.GONE);
        TextView msg = new TextView(this);
        msg.setText("ما كاينش اتصال بالإنترنت\nتحقق من الاتصال وعاود المحاولة");
        msg.setTextColor(Color.WHITE);
        msg.setTextSize(18);
        msg.setGravity(android.view.Gravity.CENTER);
        Button retry = new Button(this);
        retry.setText("عاود المحاولة");
        retry.setOnClickListener(v -> { errorBox.setVisibility(View.GONE); web.reload(); });
        errorBox.addView(msg);
        errorBox.addView(retry);
        root.addView(errorBox, new FrameLayout.LayoutParams(-1, -1));

        /* bridge غير في WebView الرئيسي اللي محبوس على دومين السيت */
        web.addJavascriptInterface(new DalilBridge(), "DalilApp");

        mahakimBox = new LinearLayout(this);
        mahakimBox.setOrientation(LinearLayout.VERTICAL);
        mahakimBox.setBackgroundColor(Color.WHITE);
        mahakimBox.setVisibility(View.GONE);
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setBackgroundColor(Color.parseColor("#1b3a5c"));
        bar.setPadding(16, 12, 16, 12);
        TextView title = new TextView(this);
        title.setText("تتبع ملفات القضايا — اختار المحكمة وابحث");
        title.setTextColor(Color.WHITE);
        title.setTextSize(16);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, -2, 1f));
        Button take = new Button(this);
        mahakimTake = take;
        take.setText("رجع بالنتيجة");
        take.setOnClickListener(v -> readMahakimResult(true));
        Button close = new Button(this);
        close.setText("إلغاء");
        close.setOnClickListener(v -> closeMahakim());
        bar.addView(title);
        bar.addView(take);
        bar.addView(close);
        mahakimBox.addView(bar);

        mahakimStatus = new LinearLayout(this);
        mahakimStatus.setOrientation(LinearLayout.VERTICAL);
        mahakimStatus.setBackgroundColor(Color.parseColor("#fff4d6"));
        mahakimStatus.setPadding(16, 8, 16, 8);
        mahakimStatus.setVisibility(View.GONE);
        mahakimStatusText = new TextView(this);
        mahakimStatusText.setTextColor(Color.parseColor("#5c4300"));
        mahakimStatusText.setTextSize(14);
        mahakimStatusText.setLayoutParams(new LinearLayout.LayoutParams(-1, -2));
        LinearLayout mahakimActions = new LinearLayout(this);
        mahakimActions.setOrientation(LinearLayout.HORIZONTAL);
        mahakimRetry = new Button(this);
        mahakimRetry.setText("عاود المحاولة");
        mahakimRetry.setOnClickListener(v -> startMahakimLoad());
        mahakimBrowser = new Button(this);
        mahakimBrowser.setText("افتح في المتصفح");
        mahakimBrowser.setOnClickListener(v -> openMahakimInBrowser());
        mahakimActions.addView(mahakimRetry, new LinearLayout.LayoutParams(0, -2, 1f));
        mahakimActions.addView(mahakimBrowser, new LinearLayout.LayoutParams(0, -2, 1f));
        mahakimStatus.addView(mahakimStatusText);
        mahakimStatus.addView(mahakimActions);
        mahakimBox.addView(mahakimStatus);

        mahakimWeb = new WebView(this);
        configureMahakimWebView();
        mahakimBox.addView(mahakimWeb, new LinearLayout.LayoutParams(-1, 0, 1f));
        root.addView(mahakimBox, new FrameLayout.LayoutParams(-1, -1));

        updateBox = new LinearLayout(this);
        updateBox.setOrientation(LinearLayout.HORIZONTAL);
        updateBox.setGravity(android.view.Gravity.CENTER_VERTICAL);
        updateBox.setBackgroundColor(Color.parseColor("#8a6d1f"));
        updateBox.setPadding(24, 16, 24, 16);
        updateBox.setVisibility(View.GONE);
        updateMsg = new TextView(this);
        updateMsg.setTextColor(Color.WHITE);
        updateMsg.setTextSize(15);
        updateMsg.setLayoutParams(new LinearLayout.LayoutParams(0, -2, 1f));
        updateBtn = new Button(this);
        updateBtn.setText("حدّث دابا");
        updateBtn.setOnClickListener(v -> installUpdate());
        Button later = new Button(this);
        later.setText("من بعد");
        later.setOnClickListener(v -> updateBox.setVisibility(View.GONE));
        updateBox.addView(updateMsg);
        updateBox.addView(updateBtn);
        updateBox.addView(later);
        FrameLayout.LayoutParams up = new FrameLayout.LayoutParams(-1, -2);
        up.gravity = android.view.Gravity.BOTTOM;
        root.addView(updateBox, up);

        setContentView(root);
        checkForUpdate();
        /* أول فتح بعد تثبيت/تحديث: مسح كاش HTTP القديم (بلا ما نمسو الكوكيز
           ولا تسجيل الدخول) باش الديزاين الجديد يبان نيشان */
        SharedPreferences appPrefs = getSharedPreferences("app", MODE_PRIVATE);
        int vc = currentVersionCode();
        if (appPrefs.getInt("lastVersionCode", 0) != vc) {
            web.clearCache(true);
            appPrefs.edit().putInt("lastVersionCode", vc).apply();
        }
        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else {
            java.util.HashMap<String, String> headers = new java.util.HashMap<>();
            headers.put("Cache-Control", "no-cache");
            web.loadUrl(HOME, headers);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER && fileCallback != null) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{ data.getData() };
                }
            }
            fileCallback.onReceiveValue(result);
            fileCallback = null;
        }
    }

    /* إعدادات شاشة محاكم. التشخيص ديال البيضاء:
       - User-Agent مزوّر (Chrome 131 على جهاز/WebView آخر) يقدر يخلي
         حماية البوابة ولا سكريبتاتها تتعامل مع الصفحة كروبوت/متصفح
         ما متطابقش. كنستعملو UA الحقيقي ديال WebView وكنحيدو غير
         علامة "; wv" باش ما يبانش كتطبيق مدمج.
       - كاش قديم يقدر يخلي SPA تحمل chunks قديمة/مكسورة، لذلك
         صفحة المحكمة كتتحمل بلا كاش.
       - النوافذ المنبثقة في WebView غير معلقة كانت تقدر تضيع؛
         كنخليو الروابط تتحل في نفس الشاشة. */
    private void configureMahakimWebView() {
        WebSettings ms = mahakimWeb.getSettings();
        ms.setJavaScriptEnabled(true);
        ms.setDomStorageEnabled(true);
        ms.setDatabaseEnabled(true);
        ms.setCacheMode(WebSettings.LOAD_NO_CACHE);
        ms.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        String ua = ms.getUserAgentString();
        if (ua != null) {
            ua = ua.replace("; wv", "").replace("Version/4.0 ", "");
            ms.setUserAgentString(ua);
        }
        ms.setUseWideViewPort(true);
        ms.setLoadWithOverviewMode(true);
        ms.setSupportZoom(true);
        ms.setBuiltInZoomControls(true);
        ms.setDisplayZoomControls(false);
        ms.setTextZoom(100);
        ms.setLoadsImagesAutomatically(true);
        ms.setBlockNetworkImage(false);
        ms.setMediaPlaybackRequiresUserGesture(false);
        ms.setJavaScriptCanOpenWindowsAutomatically(false);
        ms.setSupportMultipleWindows(false);
        ms.setAllowFileAccess(false);
        ms.setAllowContentAccess(false);
        if (Build.VERSION.SDK_INT >= 26) ms.setSafeBrowsingEnabled(true);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(mahakimWeb, true);

        mahakimWeb.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                mahakimProgress = newProgress;
                if (mahakimOpen && !mahakimFormSeen && !mahakimLoadFailed) {
                    showMahakimStatus("كيتحمل سيت المحكمة… " + newProgress
                        + "%\nإلا تعطل، افتحو في المتصفح.", true);
                }
            }
            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                if (msg != null && msg.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    mahakimDiagnostic = "خطأ في سكريبت البوابة: " + msg.message();
                }
                return true;
            }
        });

        mahakimWeb.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                String host = u.getHost() == null ? "" : u.getHost().toLowerCase();
                if ((scheme.equals("http") || scheme.equals("https"))
                        && (host.equals("mahakim.ma") || host.endsWith(".mahakim.ma")
                            || host.equals("justice.gov.ma") || host.endsWith(".justice.gov.ma")
                            || host.equals("google.com") || host.endsWith(".google.com")
                            || host.equals("gstatic.com") || host.endsWith(".gstatic.com")
                            || host.equals("recaptcha.net") || host.endsWith(".recaptcha.net")
                            || host.equals("hcaptcha.com") || host.endsWith(".hcaptcha.com")
                            || host.equals("cloudflare.com") || host.endsWith(".cloudflare.com"))) {
                    return false;
                }
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); }
                catch (Exception ignored) { }
                return true;
            }
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (mahakimOpen && !mahakimFormSeen && !mahakimLoadFailed) {
                    showMahakimStatus("كيتحمل سيت المحكمة…\nإلا تعطل، افتحو في المتصفح.", true);
                }
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                if (!mahakimOpen) return;
                /* إلا دخلنا من الرئيسية للاستدراك، كنضغطو رابط
                   «تتبع الملفات» كيفما كيدير المستخدم في المتصفح. */
                if (url != null && (url.equals("https://www.mahakim.ma/")
                        || url.equals("https://mahakim.ma/"))
                        && mahakimRootRecoveryTried && !mahakimFormSeen) {
                    view.evaluateJavascript(
                        "(function(){var as=[].slice.call(document.querySelectorAll('a'));"
                        + "var a=as.find(function(x){return (x.href||'').indexOf('/suivi/dossier-suivi')>=0"
                        + "||(x.innerText||'').indexOf('تتبع الملفات')>=0;});"
                        + "if(a){a.click();return 'clicked';}"
                        + "location.href='" + MAHAKIM + "';return 'direct';})()",
                        null);
                }
                scheduleMahakimChecks(mahakimLoadGeneration);
            }
            @Override
            public void onReceivedError(WebView view, WebResourceRequest req,
                                        WebResourceError err) {
                if (mahakimOpen && req.isForMainFrame()) {
                    mahakimLoadFailed = true;
                    mahakimDiagnostic = "خطأ تحميل " + err.getErrorCode() + ": "
                        + err.getDescription();
                    showMahakimStatus("ما تحملش سيت المحكمة داخل الابليكاسيو.\n"
                        + mahakimDiagnostic
                        + "\nعاود المحاولة ولا افتحو في المتصفح.", true);
                }
            }
            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest req,
                                            android.webkit.WebResourceResponse resp) {
                if (mahakimOpen && req.isForMainFrame() && resp.getStatusCode() >= 400) {
                    mahakimLoadFailed = true;
                    mahakimDiagnostic = "البوابة رجعات HTTP " + resp.getStatusCode()
                        + " على " + req.getUrl();
                    showMahakimStatus("سيت المحكمة ما قبلش التحميل داخل الابليكاسيو.\n"
                        + mahakimDiagnostic
                        + "\nعاود المحاولة ولا افتحو في المتصفح.", true);
                }
            }
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handlerErr,
                                           SslError error) {
                handlerErr.cancel();
                if (mahakimOpen) {
                    mahakimLoadFailed = true;
                    mahakimDiagnostic = "خطأ شهادة أمان: " + error.getPrimaryError();
                    showMahakimStatus("مشكل في شهادة أمان سيت المحكمة.\n"
                        + mahakimDiagnostic + "\nافتحو في المتصفح.", true);
                }
            }
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (!mahakimOpen) return true;
                mahakimLoadFailed = true;
                mahakimDiagnostic = "توقف محرك عرض الصفحة داخل الابليكاسيو"
                    + (detail != null && detail.didCrash() ? " (crash)" : "");
                showMahakimStatus("الصفحة ما قدراتش تتعرض داخل الابليكاسيو.\n"
                    + mahakimDiagnostic
                    + "\nعاود المحاولة ولا افتحو في المتصفح.", true);
                recreateMahakimWebView();
                return true;
            }
        });
    }

    private void recreateMahakimWebView() {
        if (mahakimBox == null || mahakimWeb == null) return;
        int index = mahakimBox.indexOfChild(mahakimWeb);
        mahakimBox.removeView(mahakimWeb);
        try { mahakimWeb.destroy(); } catch (Exception ignored) { }
        mahakimWeb = new WebView(this);
        configureMahakimWebView();
        mahakimBox.addView(mahakimWeb, index < 0 ? mahakimBox.getChildCount() : index,
            new LinearLayout.LayoutParams(-1, 0, 1f));
    }

    private void showMahakimStatus(String text, boolean actions) {
        if (mahakimStatus == null) return;
        mahakimStatusText.setText(text);
        mahakimRetry.setVisibility(actions ? View.VISIBLE : View.GONE);
        mahakimBrowser.setVisibility(actions ? View.VISIBLE : View.GONE);
        mahakimStatus.setVisibility(View.VISIBLE);
    }

    private void startMahakimLoad() {
        mahakimLoadGeneration++;
        mahakimContentSeen = false;
        mahakimFormSeen = false;
        mahakimLoadFailed = false;
        mahakimRootRecoveryTried = false;
        mahakimBrowserFallbackOpened = false;
        mahakimProgress = 0;
        mahakimDiagnostic = "";
        showMahakimStatus("كيتحمل سيت المحكمة…\nإلا تعطل، افتحو في المتصفح.", true);
        loadMahakimUrl(MAHAKIM);
        final int gen = mahakimLoadGeneration;
        /* تشخيص ظاهر في ثواني، ماشي شاشة بيضاء صامتة:
           6 ثواني: إلا كاين هيكل بلا استمارة، نجربو الدخول من
           الرئيسية والضغط على «تتبع الملفات». 12 ثانية: إلا ما
           بانتش الاستمارة، كنفتحو متصفح الهاتف تلقائياً مع نسخ
           رقم الملف، باش الخدمة تكمل فعلاً. */
        handler.postDelayed(() -> {
            if (mahakimOpen && gen == mahakimLoadGeneration && !mahakimFormSeen) {
                checkMahakimContent(gen, 1);
            }
        }, 6000);
        handler.postDelayed(() -> {
            if (mahakimOpen && gen == mahakimLoadGeneration && !mahakimFormSeen
                    && !mahakimBrowserFallbackOpened) {
                checkMahakimContent(gen, 2);
            }
        }, 12000);
        /* إلا حتى فحص الصفحة تعلق، البديل ما يبقاش معلق معه */
        handler.postDelayed(() -> {
            if (mahakimOpen && gen == mahakimLoadGeneration && !mahakimFormSeen
                    && !mahakimBrowserFallbackOpened) {
                openMahakimInBrowser();
            }
        }, 13500);
    }

    private void loadMahakimUrl(String url) {
        java.util.Map<String, String> headers = new java.util.HashMap<>();
        headers.put("Accept-Language", "ar-MA,ar;q=0.9,fr;q=0.7");
        headers.put("Cache-Control", "no-cache");
        mahakimWeb.loadUrl(url, headers);
    }

    private void scheduleMahakimChecks(int gen) {
        for (int delay : new int[]{500, 1200, 2500, 4500}) {
            handler.postDelayed(() -> {
                if (!mahakimOpen || gen != mahakimLoadGeneration) return;
                checkMahakimContent(gen, 0);
            }, delay);
        }
    }

    /* stage: 0 فحص عادي، 1 استدراك بعد 6 ثواني، 2 بديل المتصفح بعد 12 */
    private void checkMahakimContent(int gen, int stage) {
        mahakimWeb.evaluateJavascript(
            "(function(){var t=document.body?(document.body.innerText||''):'';"
            + "var vis=function(el){return el&&el.offsetParent!==null;};"
            + "var inputs=[].slice.call(document.querySelectorAll('input,select'))"
            + ".filter(vis).length;"
            + "var form=(t.indexOf('رقم الملف')>=0"
            + "&&(t.indexOf('رمز الملف')>=0||t.indexOf('السنة')>=0))"
            + "||(inputs>=3&&t.indexOf('البحث عن')>=0);"
            + "return JSON.stringify({len:t.trim().length,inputs:inputs,form:form,"
            + "ready:document.readyState,url:location.href,title:document.title});})()",
            value -> {
                if (!mahakimOpen || gen != mahakimLoadGeneration) return;
                int len = 0;
                int inputs = 0;
                String ready = "";
                String url = "";
                try {
                    org.json.JSONObject j = new org.json.JSONObject(
                        new org.json.JSONTokener(value).nextValue().toString());
                    len = j.optInt("len", 0);
                    inputs = j.optInt("inputs", 0);
                    ready = j.optString("ready", "");
                    url = j.optString("url", "");
                    if (j.optBoolean("form", false)) {
                        mahakimFormSeen = true;
                        mahakimContentSeen = true;
                        mahakimLoadFailed = false;
                        mahakimStatus.setVisibility(View.GONE);
                        prefillMahakim();
                        return;
                    }
                    if (len > 80) mahakimContentSeen = true;
                } catch (Exception ignored) { }

                String detail = "التقدم " + mahakimProgress + "%، حالة الصفحة "
                    + (ready.isEmpty() ? "غير معروفة" : ready)
                    + "، النص المعروض " + len + " حرف، الخانات " + inputs
                    + (url.isEmpty() ? "" : "\n" + url)
                    + (mahakimDiagnostic.isEmpty() ? "" : "\n" + mahakimDiagnostic);

                if (stage == 1 && !mahakimRootRecoveryTried && len > 80) {
                    /* الهيكل تحمل ولكن الاستمارة ما بانتش: غالباً
                       الدخول المباشر ما فعّلش مسار SPA. ندخلو من
                       الرئيسية ونضغطو رابط تتبع الملفات. */
                    mahakimRootRecoveryTried = true;
                    mahakimLoadFailed = false;
                    showMahakimStatus("الاستمارة ما بانتش من الرابط المباشر، "
                        + "كنجربو الدخول من الصفحة الرئيسية…\n" + detail, true);
                    try {
                        mahakimWeb.clearCache(true);
                        WebStorage.getInstance().deleteOrigin("https://www.mahakim.ma");
                    } catch (Exception ignored) { }
                    loadMahakimUrl("https://www.mahakim.ma/");
                    return;
                }
                if (stage == 1) {
                    showMahakimStatus("سيت المحكمة مازال ما بيّنش الاستمارة داخل "
                        + "الابليكاسيو. يقدر يكون الحجب على WebView ولا "
                        + "الاتصال بطيء.\n" + detail
                        + "\nعاود المحاولة ولا افتحو في المتصفح.", true);
                } else if (stage == 2) {
                    showMahakimStatus("الاستمارة ما تحملاتش داخل الابليكاسيو، "
                        + "غنفتحوها في متصفح الهاتف.\n" + detail, true);
                    openMahakimInBrowser();
                }
            });
    }

    private void openMahakimInBrowser() {
        if (mahakimBrowserFallbackOpened) return;
        if (pendingFull != null && !pendingFull.trim().isEmpty()) {
            try {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("رقم الملف", pendingFull.trim()));
                    Toast.makeText(this,
                        "تنسخ رقم الملف " + pendingFull.trim() + "، لصقو في الاستمارة",
                        Toast.LENGTH_LONG).show();
                }
            } catch (Exception ignored) { }
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(MAHAKIM)));
            mahakimBrowserFallbackOpened = true;
            closeMahakim();
        } catch (Exception e) {
            mahakimDiagnostic = "ما لقيناش متصفح يفتح الرابط: " + e.getMessage();
            showMahakimStatus("ما قدرناش نفتحو المتصفح.\n" + mahakimDiagnostic
                + "\nعاود المحاولة.", true);
        }
    }

    private void openMahakim(int caseId, String seq, String code, String year, String full) {
        pendingCaseId = caseId;
        pendingSeq = seq == null ? "" : seq;
        pendingCode = code == null ? "" : code;
        pendingYear = year == null ? "" : year;
        pendingFull = full == null ? "" : full;
        lastSeenText = "";
        mahakimOpen = true;
        /* بلا ملف (من الصفحة الرئيسية): تصفح فقط، زر الرجوع بالنتيجة يختفي */
        mahakimTake.setVisibility(caseId > 0 ? View.VISIBLE : View.GONE);
        mahakimBox.setVisibility(View.VISIBLE);
        startMahakimLoad();
        handler.postDelayed(this::pollMahakim, 2500);
    }

    private void closeMahakim() {
        mahakimOpen = false;
        mahakimLoadGeneration++;
        if (mahakimStatus != null) mahakimStatus.setVisibility(View.GONE);
        mahakimBox.setVisibility(View.GONE);
        mahakimWeb.loadUrl("about:blank");
    }

    /* تعمير خانات الرقم/الرمز/السنة فقط. الكابتشا والمحكمة ما كنقيسوهمش:
       المستخدم كيختار المحكمة وكيدخل رمز التحقق بيدو إلا بان. */
    private void prefillMahakim() {
        String js = "(function(){try{"
            + "var vals={seq:" + org.json.JSONObject.quote(pendingSeq)
            + ",code:" + org.json.JSONObject.quote(pendingCode)
            + ",year:" + org.json.JSONObject.quote(pendingYear) + "};"
            + "function setVal(el,v){if(!el||!v||el.value===v)return;"
            + "var p=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value');"
            + "if(p&&p.set)p.set.call(el,v);else el.value=v;"
            + "el.dispatchEvent(new Event('input',{bubbles:true}));"
            + "el.dispatchEvent(new Event('change',{bubbles:true}));}"
            + "function labelOf(el){var t=(el.placeholder||'')+' '+(el.name||'')+' '+(el.id||'')+' '+(el.getAttribute('aria-label')||'');"
            + "if(el.id){var l=document.querySelector('label[for=\"'+el.id+'\"]');if(l)t+=' '+l.innerText;}"
            + "var par=el.closest('div');if(par)t+=' '+(par.innerText||'').slice(0,80);return t;}"
            + "var inputs=[].slice.call(document.querySelectorAll('input')).filter(function(el){"
            + "var ty=(el.type||'text').toLowerCase();"
            + "return (ty==='text'||ty==='number'||ty==='tel')&&el.offsetParent!==null;});"
            + "var done={};"
            + "inputs.forEach(function(el){var t=labelOf(el);"
            + "if(/تحقق|captcha|vérification|verification/i.test(t))return;"
            + "if(!done.year&&/سنة|année|annee/i.test(t)){setVal(el,vals.year);done.year=1;}"
            + "else if(!done.code&&/رمز|code/i.test(t)){setVal(el,vals.code);done.code=1;}"
            + "else if(!done.seq&&/رقم|numéro|numero/i.test(t)){setVal(el,vals.seq);done.seq=1;}});"
            + "if(!done.seq&&!done.code&&!done.year&&inputs.length>=3){"
            + "setVal(inputs[0],vals.seq);setVal(inputs[1],vals.code);setVal(inputs[2],vals.year);}"
            + "}catch(e){}})()";
        mahakimWeb.evaluateJavascript(js, null);
    }

    /* كنراقبو النص المعروض: ملي تبان علامات النتيجة ويستقر النص، كنرجعو بيه */
    private void pollMahakim() {
        if (!mahakimOpen) return;
        readMahakimResult(false);
        handler.postDelayed(this::pollMahakim, 2000);
    }

    private void readMahakimResult(boolean manual) {
        if (!mahakimOpen) return;
        /* caseId <= 0: دخول من الصفحة الرئيسية بلا ملف — تصفح فقط،
           ما كنراقبوش النتيجة وما كنرجعو والو، غير الإغلاق اليدوي */
        if (pendingCaseId <= 0) {
            if (manual) closeMahakim();
            return;
        }
        mahakimWeb.evaluateJavascript(
            "(function(){return document.body?document.body.innerText:''})()",
            value -> {
                String text = "";
                try {
                    text = new org.json.JSONTokener(value).nextValue().toString();
                } catch (Exception ignored) { }
                if (manual) { deliverMahakim(text); return; }
                boolean looksLikeResult =
                    (text.contains("آخر إجراء") || text.contains("المآل")
                        || text.contains("تاريخ الجلسة") || text.contains("الإجراءات"))
                    && text.length() > 200
                    && (pendingFull.isEmpty() || text.contains(pendingFull)
                        || text.contains(pendingSeq));
                if (looksLikeResult && text.equals(lastSeenText)) {
                    deliverMahakim(text);
                } else {
                    lastSeenText = text;
                }
            });
    }

    private void deliverMahakim(String rawText) {
        int caseId = pendingCaseId;
        closeMahakim();
        String js = "window.__dalilMahakimResult&&window.__dalilMahakimResult("
            + caseId + "," + org.json.JSONObject.quote(rawText == null ? "" : rawText) + ")";
        web.evaluateJavascript(js, null);
    }

    private int currentVersionCode() {
        try {
            if (Build.VERSION.SDK_INT >= 28)
                return (int) getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode();
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
        } catch (Exception e) { return 0; }
    }

    private void checkForUpdate() {
        new Thread(() -> {
            try {
                java.net.HttpURLConnection c = (java.net.HttpURLConnection)
                    new java.net.URL(VERSION_URL + "?t=" + System.currentTimeMillis()).openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000);
                c.setRequestProperty("Cache-Control", "no-cache");
                java.io.BufferedReader r = new java.io.BufferedReader(
                    new java.io.InputStreamReader(c.getInputStream(), "UTF-8"));
                StringBuilder sb = new StringBuilder(); String line;
                while ((line = r.readLine()) != null) sb.append(line);
                org.json.JSONObject j = new org.json.JSONObject(sb.toString());
                int vc = j.optInt("versionCode", 0);
                String apk = j.optString("apkUrl", "");
                if (vc > currentVersionCode() && apk.startsWith("https://dalil-almohami.vercel.app/")) {
                    runOnUiThread(() -> startUpdateDownload(vc, apk));
                }
            } catch (Exception ignored) { /* بلا كونكسيو: نتجاهلو، الفحص الجاي عند الفتح */ }
        }).start();
    }

    private void startUpdateDownload(int vc, String apkUrl) {
        pendingVersionCode = vc;
        SharedPreferences prefs = getSharedPreferences("update", MODE_PRIVATE);
        long savedId = prefs.getLong("downloadId", -1);
        int savedVc = prefs.getInt("versionCode", 0);
        if (savedId > 0 && savedVc == vc && downloadStatus(savedId) == DownloadManager.STATUS_SUCCESSFUL) {
            updateDownloadId = savedId;
            showUpdateReady();
            return;
        }
        updateMsg.setText("كاينة نسخة جديدة من الابليكاسيو، كتنزّل في الخلفية…");
        updateBtn.setVisibility(View.GONE);
        updateBox.setVisibility(View.VISIBLE);
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(apkUrl));
        req.setTitle("تحديث دليل المحامي والكتاب");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_HIDDEN);
        req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
            "dalil-almohami-update.apk");
        try {
            updateDownloadId = dm.enqueue(req);
        } catch (Exception e) { updateBox.setVisibility(View.GONE); return; }
        prefs.edit().putLong("downloadId", updateDownloadId).putInt("versionCode", vc).apply();
        if (downloadReceiver == null) {
            downloadReceiver = new BroadcastReceiver() {
                @Override public void onReceive(Context ctx, Intent intent) {
                    long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                    if (id == updateDownloadId
                        && downloadStatus(id) == DownloadManager.STATUS_SUCCESSFUL) showUpdateReady();
                }
            };
            registerReceiver(downloadReceiver,
                new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
        }
    }

    private int downloadStatus(long id) {
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        try (Cursor cur = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (cur != null && cur.moveToFirst())
                return cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
        } catch (Exception ignored) { }
        return -1;
    }

    private void showUpdateReady() {
        updateMsg.setText("النسخة الجديدة واجدة، ضغط حدّث دابا");
        updateBtn.setVisibility(View.VISIBLE);
        updateBox.setVisibility(View.VISIBLE);
    }

    private void installUpdate() {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) { }
            updateMsg.setText("سمح بالتثبيت من هاد الابليكاسيو مرة وحدة، ومن بعد ضغط حدّث دابا");
            return;
        }
        DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        Uri uri = dm.getUriForDownloadedFile(updateDownloadId);
        if (uri == null) { checkForUpdate(); return; }
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(intent); } catch (Exception ignored) { }
    }

    @Override
    public void onBackPressed() {
        if (mahakimOpen) closeMahakim();
        else if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }
}
