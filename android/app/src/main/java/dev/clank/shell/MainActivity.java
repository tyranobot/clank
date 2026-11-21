package dev.clank.shell;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;

/**
 * Clank's shell: the display's web page, full screen, with the things a web
 * page in a browser cannot have. The screen stays on, sound plays without a
 * touch, the microphone is allowed once and for all, and the page is given
 * "ClankShell", through which Clank can see which apps are installed and open
 * them. Only the display's own address is ever shown here; any other link
 * opens outside.
 */
public class MainActivity extends Activity {
    private static final String ADDRESS = "url";
    private static final int MICROPHONE_REQUEST = 1;
    private static final int LOCATION_REQUEST = 2;
    private static final long RETRY_MS = 5000;

    private WebView web;
    private SharedPreferences preferences;
    private final Handler handler = new Handler(Looper.getMainLooper());
    // The page asked for the microphone before the person had allowed it.
    private PermissionRequest waitingForMicrophone;
    // The page asked where the tablet is before the person had allowed that.
    private String waitingForLocationOrigin;
    private GeolocationPermissions.Callback waitingForLocation;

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
        hideSystemBars();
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
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri target = request.getUrl();
            if ("clank".equals(target.getScheme())) {
                if ("address".equals(target.getHost())) {
                    askForAddress();
                } else {
                    view.loadUrl(address());
                }
                return true;
            }
            if (isDisplay(target)) {
                return false;
            }
            open(new Intent(Intent.ACTION_VIEW, target));
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) {
                return;
            }
            String page = "<body style='margin:0;height:100vh;display:grid;place-content:center;gap:1.2rem;"
                    + "background:#1e1e2e;color:#cdd6f4;font:1.2rem system-ui;text-align:center'>"
                    + "<div>Clank's display cannot be reached.</div>"
                    + "<div style='color:#a6adc8;font-size:1rem'>" + address() + "</div>"
                    + "<div style='color:#a6adc8;font-size:1rem'>Trying again every few seconds.</div>"
                    + "<a href='clank://address' style='color:#cba6f7'>Change the address</a></body>";
            view.loadDataWithBaseURL(null, page, "text/html", "utf-8", null);
            handler.removeCallbacksAndMessages(null);
            handler.postDelayed(() -> web.loadUrl(address()), RETRY_MS);
        }
    }

    private boolean mayLocate() {
        return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** Lets the display, and only the display, use the microphone and the tablet's location. */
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
            for (String resource : request.getResources()) {
                wantsMicrophone |= PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource);
            }
            if (!wantsMicrophone || !isDisplay(request.getOrigin())) {
                request.deny();
            } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                waitingForMicrophone = request;
                requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
            }
        }
    }

    private boolean open(Intent intent) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException error) {
            return false;
        }
    }

    /** What the display's page can ask of the tablet, as window.ClankShell. */
    private class Shell {
        /** The apps that can be opened: [{"name": ..., "package": ...}], as JSON. */
        @JavascriptInterface
        public String listApps() {
            PackageManager packages = getPackageManager();
            Intent launchable = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> found = packages.queryIntentActivities(launchable, 0);
            JSONArray apps = new JSONArray();
            for (ResolveInfo info : found) {
                if (getPackageName().equals(info.activityInfo.packageName)) {
                    continue;
                }
                try {
                    apps.put(new JSONObject()
                            .put("name", String.valueOf(info.loadLabel(packages)))
                            .put("package", info.activityInfo.packageName));
                } catch (JSONException impossible) {
                    // Both values are plain text.
                }
            }
            return apps.toString();
        }

        /** Open an installed app by its package name. False if it is not installed. */
        @JavascriptInterface
        public boolean openApp(String packageName) {
            Intent launch = getPackageManager().getLaunchIntentForPackage(packageName);
            return launch != null && open(launch);
        }

        /** Open a link in whichever app handles it: a stream in its own app, say. */
        @JavascriptInterface
        public boolean openLink(String link) {
            return open(new Intent(Intent.ACTION_VIEW, Uri.parse(link)));
        }

        /** Which version of the shell this is. */
        @JavascriptInterface
        public String version() {
            return BuildConfig.VERSION_NAME;
        }
    }
}
