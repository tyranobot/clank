package dev.clank.shell;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;



/**
 * Clank's shell: the display's web page, full screen, with the things a web
 * page in a browser cannot have. The screen stays on, sound plays without a
 * touch, the microphone is allowed once and for all, and the page is given
 * "ClankShell", through which Clank can see which apps are installed and open
 * them. Only the display's own address is ever shown here; any other link
 * opens outside.
 */
public class MainActivity extends Activity {
    static final String ADDRESS = "url";
    /** Whether the small Clank button shows over a video streaming app.
     *  Kept here, where the service that draws it reads it (Hands.java). */
    static final String OVER_APPS = "over_apps";
    private static final int MICROPHONE_REQUEST = 1;
    private static final int LOCATION_REQUEST = 2;
    private static final int NOTICES_REQUEST = 3;
    private static final int CAMERA_REQUEST = 4;
    private static final long RETRY_MS = 5000;
    private static final String TAILSCALE = "com.tailscale.ipn";

    private WebView web;
    private SharedPreferences preferences;
    private final Handler handler = new Handler(Looper.getMainLooper());
    // The page asked for the microphone before the person had allowed it.
    private PermissionRequest waitingForMicrophone;
    // The page asked for the camera before the person had allowed it.
    private PermissionRequest waitingForCamera;
    // The page asked where the tablet is before the person had allowed that.
    private String waitingForLocationOrigin;
    private GeolocationPermissions.Callback waitingForLocation;
    // The page in view is the one that says the display cannot be reached,
    // whose links may open the tablet's Wi-Fi settings and Tailscale.
    private boolean showingTrouble;
    // Clank is in front, which is when Android lets his hearing be kept.
    private boolean inFront;
    // The display wants hearing kept while other apps are in front.
    private boolean hearingWanted;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        preferences = getPreferences(MODE_PRIVATE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setGeolocationEnabled(true);
        // The page goes on running, and listening, while another app is in front.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.addJavascriptInterface(new Shell(), "ClankShell");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Permissions());

        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
        }
        if (address().isEmpty()) {
            askForAddress();
        } else {
            web.loadUrl(address());
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        inFront = true;
        hideSystemBars();
        keepHearing();
    }

    @Override
    protected void onPause() {
        inFront = false;
        super.onPause();
    }

    /** Start or stop the service that keeps the microphone while another app
     *  is in front, as the display last asked. It can only be started while
     *  Clank is in front and the microphone has been allowed. */
    private void keepHearing() {
        if (!hearingWanted) {
            Ears.stop(this);
            return;
        }
        if (!inFront || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                && !preferences.getBoolean("asked_notices", false)) {
            // Asked once. Refused, he still listens; Android only hides the notice.
            preferences.edit().putBoolean("asked_notices", true).apply();
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTICES_REQUEST);
        }
        Ears.start(this);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        }
    }

    @Override
    protected void onDestroy() {
        Ears.stop(this);
        handler.removeCallbacksAndMessages(null);
        web.destroy();
        super.onDestroy();
    }

    private void hideSystemBars() {
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            controller.hide(WindowInsets.Type.systemBars());
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        } else {
            web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
    }

    private String address() {
        return preferences.getString(ADDRESS, BuildConfig.DEFAULT_URL);
    }

    /** Whether a page belongs to the display, and so may use the microphone and the shell. */
    private boolean isDisplay(Uri page) {
        Uri home = Uri.parse(address());
        return page != null && home.getHost() != null
                && home.getHost().equals(page.getHost())
                && home.getPort() == page.getPort()
                && String.valueOf(home.getScheme()).equals(page.getScheme());
    }

    private void askForAddress() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://my-computer.my-tailnet.ts.net");
        input.setText(address());
        new AlertDialog.Builder(this)
                .setTitle("Where is the display?")
                .setMessage("The address of the computer running Clank's display server.")
                .setView(input)
                .setCancelable(!address().isEmpty())
                .setPositiveButton("Open", (dialog, which) -> {
                    String entered = input.getText().toString().trim();
                    if (!entered.contains("://")) {
                        entered = "https://" + entered;
                    }
                    preferences.edit().putString(ADDRESS, entered).apply();
                    web.loadUrl(entered);
                })
                .show();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == LOCATION_REQUEST && waitingForLocation != null) {
            // Either kind of location will do; the page rounds it to a kilometre anyway.
            boolean allowed = false;
            for (int result : results) {
                allowed |= result == PackageManager.PERMISSION_GRANTED;
            }
            waitingForLocation.invoke(waitingForLocationOrigin, allowed, false);
            waitingForLocation = null;
            return;
        }
        if (request == CAMERA_REQUEST && waitingForCamera != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                waitingForCamera.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            } else {
                waitingForCamera.deny();
            }
            waitingForCamera = null;
            return;
        }
        if (request == MICROPHONE_REQUEST) {
            // Allowed just now, perhaps: his hearing can be kept from here on.
            keepHearing();
        }
        if (request != MICROPHONE_REQUEST || waitingForMicrophone == null) {
            return;
        }
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            waitingForMicrophone.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        } else {
            waitingForMicrophone.deny();
        }
        waitingForMicrophone = null;
    }

    /** Keeps the view on the display, and says so plainly when it cannot be reached. */
    private class Pages extends WebViewClient {
        // Android may end the part of the WebView that runs the page, to free
        // memory while another app is in front. Left alone that ends the whole
        // app; this starts the display again instead.
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            // Anything with an address of its own is not the trouble page.
            if (url != null && isDisplay(Uri.parse(url))) {
                showingTrouble = false;
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri target = request.getUrl();
            if ("clank".equals(target.getScheme())) {
                if ("address".equals(target.getHost())) {
                    askForAddress();
                } else if (showingTrouble && "wifi".equals(target.getHost())) {
                    startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS));
                } else if (showingTrouble && "tailscale".equals(target.getHost())) {
                    Apps.open(MainActivity.this, TAILSCALE);
                } else {
                    view.loadUrl(address());
                }
                return true;
            }
            if (isDisplay(target)) {
                return false;
            }
            Apps.openLink(MainActivity.this, target.toString(), "");
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) {
                return;
            }
            String[] why = whyUnreachable();
            String page = "<body style='margin:0;height:100vh;display:grid;place-content:center;gap:1.2rem;"
                    + "background:#1e1e2e;color:#cdd6f4;font:1.2rem system-ui;text-align:center;padding:0 2rem'>"
                    + "<div>Clank's display cannot be reached.</div>"
                    + "<div style='font-size:1.1rem'>" + why[0] + "</div>"
                    + why[1]
                    + "<div style='color:#a6adc8;font-size:1rem'>" + address() + "</div>"
                    + "<div style='color:#a6adc8;font-size:1rem'>Trying again every few seconds.</div>"
                    + "<a href='clank://address' style='color:#cba6f7'>Change the address</a></body>";
            showingTrouble = true;
            view.loadDataWithBaseURL(null, page, "text/html", "utf-8", null);
            handler.removeCallbacksAndMessages(null);
            handler.postDelayed(() -> web.loadUrl(address()), RETRY_MS);
        }
    }

    /** Why the display cannot be reached, as far as the tablet can tell, and
     *  a link to where it is put right: the reason in words, then the link. */
    private String[] whyUnreachable() {
        ConnectivityManager networks = getSystemService(ConnectivityManager.class);
        boolean online = false;
        boolean tunnel = false;
        for (Network network : networks.getAllNetworks()) {
            NetworkCapabilities can = networks.getNetworkCapabilities(network);
            if (can == null) {
                continue;
            }
            if (can.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                tunnel = true;
            } else if (can.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                online = true;
            }
        }
        String link = "<a href='clank://%s' style='color:#1e1e2e;background:#cba6f7;padding:0.7rem 1.4rem;"
                + "border-radius:2rem;text-decoration:none;justify-self:center'>%s</a>";
        if (!online) {
            return new String[] {"This tablet has no Wi-Fi connection.", String.format(link, "wifi", "Open Wi-Fi settings")};
        }
        String host = String.valueOf(Uri.parse(address()).getHost());
        boolean overTailscale = host.endsWith(".ts.net") || host.startsWith("100.");
        if (overTailscale && !tunnel) {
            return new String[] {"Tailscale is turned off on this tablet.", String.format(link, "tailscale", "Open Tailscale")};
        }
        return new String[] {
            "The tablet is connected, but the computer that runs Clank is not answering. It may be off, asleep, or Clank may be stopped.",
            overTailscale ? String.format(link, "tailscale", "Check Tailscale") : ""
        };
    }

    private boolean mayLocate() {
        return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** Lets the display, and only the display, use the microphone, the camera and the tablet's location. */
    private class Permissions extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (!isDisplay(Uri.parse(origin))) {
                callback.invoke(origin, false, false);
            } else if (mayLocate()) {
                callback.invoke(origin, true, false);
            } else {
                // Asked the first time a widget wants it, not when the app opens.
                waitingForLocationOrigin = origin;
                waitingForLocation = callback;
                requestPermissions(
                        new String[] {Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION},
                        LOCATION_REQUEST);
            }
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            boolean wantsMicrophone = false;
            boolean wantsCamera = false;
            for (String resource : request.getResources()) {
                wantsMicrophone |= PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource);
                wantsCamera |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource);
            }
            if (wantsCamera && !wantsMicrophone && isDisplay(request.getOrigin())) {
                // The camera by itself, for a picture a person is taking: the
                // display never asks for it together with the microphone.
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    waitingForCamera = request;
                    requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA_REQUEST);
                }
            } else if (!wantsMicrophone || wantsCamera || !isDisplay(request.getOrigin())) {
                request.deny();
            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                waitingForMicrophone = request;
                requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
            }
        }
    }

    /** What the display's page can ask of the tablet, as window.ClankShell. */
    private class Shell {
        /** The apps that can be opened: [{"name": ..., "package": ...}], as JSON. */
        @JavascriptInterface
        public String listApps() {
            return Apps.list(MainActivity.this).toString();
        }

        /** Open an installed app by its package name. False if it is not installed. */
        @JavascriptInterface
        public boolean openApp(String packageName) {
            return Apps.open(MainActivity.this, packageName);
        }

        /** Open a link in whichever app handles it: a stream in its own app, say. */
        @JavascriptInterface
        public boolean openLink(String link) {
            return Apps.openLink(MainActivity.this, link, "");
        }

        /** Open a link in one named app, whatever Android would have chosen.
         *  False if that app does not take such links. */
        @JavascriptInterface
        public boolean openLinkIn(String link, String packageName) {
            return Apps.openLink(MainActivity.this, link, packageName);
        }

        /** The apps that say this link in particular is theirs, as a JSON list
         *  of package names, browsers left out. */
        @JavascriptInterface
        public String linkApps(String link) {
            return Apps.linkApps(MainActivity.this, link).toString();
        }

        /** Open an app on its results for a search. False if it offers no such way in. */
        @JavascriptInterface
        public boolean searchApp(String packageName, String query) {
            return Apps.search(MainActivity.this, packageName, query);
        }

        /** Whether hearing is on at the display, so that the microphone
         *  should be kept while another app is in front. */
        @JavascriptInterface
        public void hearing(boolean wanted) {
            handler.post(() -> {
                hearingWanted = wanted;
                keepHearing();
            });
        }

        /** Whether the small Clank button shows over a video streaming app. */
        @JavascriptInterface
        public boolean overApps() {
            return preferences.getBoolean(OVER_APPS, true);
        }

        /** Turn that button on or off. It is the display's switch that asks;
         *  the choice is kept by the app, so it holds while the page is not
         *  running. */
        @JavascriptInterface
        public void setOverApps(boolean wanted) {
            preferences.edit().putBoolean(OVER_APPS, wanted).apply();
        }

        /** Whether the tablet has a camera the display may ask to use. */
        @JavascriptInterface
        public boolean camera() {
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
        }

        /** The display has gone to sleep, or woken: asleep, the screen's own
         *  light is turned down as far as Android allows, so that a dark
         *  picture is a dark screen; awake, it is the tablet's setting again.
         *  The screen still takes the touch that wakes it. */
        @JavascriptInterface
        public void asleep(boolean sleeping) {
            handler.post(() -> {
                WindowManager.LayoutParams window = getWindow().getAttributes();
                window.screenBrightness = sleeping
                        ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_OFF
                        : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                getWindow().setAttributes(window);
            });
        }

        /** Which version of the shell this is. */
        @JavascriptInterface
        public String version() {
            return BuildConfig.VERSION_NAME;
        }
    }
}
