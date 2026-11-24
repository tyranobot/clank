package dev.clank.shell;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.annotation.TargetApi;
import android.graphics.Bitmap;
import android.annotation.SuppressLint;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * Clank's hands inside other apps: an accessibility service that reads what
 * is on screen and taps it, so that "put the game on" can end with the game
 * playing and not just with the right app open.
 *
 * Clank answers to anyone in the room, so what this may do is fixed here, in
 * code that nothing said to him can change:
 *
 * - It acts only while one of the apps listed here is in front: the video
 *   streaming apps in STREAMING and the everyday apps in EVERYDAY (maps, the
 *   clock, music, photos). In any other app every request is refused.
 * - It will not press anything labelled as buying, renting, subscribing or
 *   signing out, or anything showing a price. In the everyday apps it also
 *   will not press what sends something out or throws something away:
 *   sharing, posting, sending, calling, ordering, booking, the trash.
 * - It never reads or fills a password field.
 * - In the apps in WATCHED (a game) it may take a picture of the screen and
 *   touch a point on it, to find its way through the menus. A game has no
 *   labels, so nothing here can tell a harmless button from one that spends:
 *   what Clank may press there is a rule he is given, not one this code can
 *   keep. What it does keep: a touch lands only while the game itself is in
 *   front, so never on the Play Store's sheet that real money goes through,
 *   and never in any other app. A picture is taken nowhere else.
 * - While one of those apps, or a video streaming app, is in front it shows
 *   a small button over it, which opens a panel of the display's own pages
 *   beside it: help for a battle without leaving the game, the scores and
 *   the fantasy matchup beside a live game. Both are gone the moment any
 *   other app is in front, and nothing is drawn over any other app. Over a
 *   streaming app the panel only shows the display's pages: no picture is
 *   taken there.
 *
 * It does nothing until the person turns it on in Android's accessibility
 * settings (android/README.md says how).
 */
public class Hands extends AccessibilityService {
    /** The apps this may read and tap. Adding one is a decision for a person:
     *  it means Clank can press what is in it. */
    static final Set<String> STREAMING = new HashSet<>(Arrays.asList(
            "com.hulu.plus",
            "com.netflix.mediaclient",
            "com.disney.disneyplus",
            "com.wbd.stream",
            "com.amazon.avod.thirdpartyclient",
            "com.peacocktv.peacockandroid",
            "com.google.android.youtube",
            "com.google.android.apps.youtube.unplugged",
            "com.espn.score_center",
            "com.cbs.app",
            "com.apple.atve.androidtv.appletv",
            "com.samsung.android.tvplus",
            "com.fubo.android",
            "com.sling"));

    /** Everyday apps this may also read and tap: nothing in them sends a
     *  message, spends money by itself, or changes the tablet or the house.
     *  The user chose these on 23 November 2026. Adding one is, again, a
     *  decision for a person. */
    static final Set<String> EVERYDAY = new HashSet<>(Arrays.asList(
            "com.google.android.apps.maps",
            "com.sec.android.app.clockpackage",
            "com.google.android.deskclock",
            "com.sec.android.app.popupcalculator",
            "com.google.android.calculator",
            "com.samsung.android.app.spage",
            "com.google.android.apps.youtube.music",
            "com.spotify.music",
            "com.google.android.videos",
            "com.google.android.apps.photos",
            "com.sec.android.gallery3d"));

    /** Apps this may take a picture of and touch at a point: a game draws
     *  its whole screen itself, so there are no labels to read or to judge a
     *  press by. On 23 November 2026 the user agreed to Clank taking pictures
     *  of Pokemon Champions, to read their team out of it, and then, told
     *  that no code could guard the presses, to his touching its menus to
     *  find the team by himself. The picture is of the whole screen, so it
     *  also shows a notification that happens to be over the game at that
     *  moment. Adding an app is a decision for a person. */
    static final Set<String> WATCHED = new HashSet<>(Arrays.asList(
            "jp.pokemon.pokemonchampions"));

    /** Every app this may read and tap. */
    static final Set<String> ALLOWED = new HashSet<>();
    static {
        ALLOWED.addAll(STREAMING);
        ALLOWED.addAll(EVERYDAY);
    }

    /** Labels never pressed in an everyday app, besides those below: what
     *  sends something out of the tablet, or throws something away. Not
     *  applied in streaming apps, where a show may be called "Call the
     *  Midwife". */
    private static final Pattern NEVER_PRESSED_EVERYDAY = Pattern.compile(
            "^\\s*(share|post|send|call|order|book|reserve|uninstall|trash|bin|empty|move to (the )?(trash|bin)|"
                    + "write a review|add (a )?photo|upload|invite|message)\\b",
            Pattern.CASE_INSENSITIVE);

    /** Labels that are never pressed: spending money, or leaving the account. */
    private static final Pattern NEVER_PRESSED = Pattern.compile(
            "^\\s*(buy|rent|purchase|subscribe|upgrade|sign up|sign out|log out|checkout|pay\\b|add[- ]on|"
                    + "start (your |my )?free trial|get (premium|the add-on)|delete|remove profile)"
                    + "|[$\\u20ac\\u00a3]\\s?\\d",
            Pattern.CASE_INSENSITIVE);

    private static final int MAX_ITEMS = 150;
    private static final int MAX_LABEL = 80;
    private static final int MAX_TYPED = 100;
    private static final int MAX_DEPTH = 40;
    /** How long one look may spend reading a screen. An app in the middle of
     *  changing its screen can answer each question slowly. */
    private static final long MAX_LOOK_MS = 2500;
    private long lookUntil;

    /** The running service, or null while it is turned off. */
    static volatile Hands running;

    /** What the last look() listed, by its number, for tap() to find. */
    private final List<AccessibilityNodeInfo> listed = new ArrayList<>();

    @Override
    protected void onServiceConnected() {
        // Android then sends events from these apps alone.
        AccessibilityServiceInfo info = getServiceInfo();
        Set<String> heard = new HashSet<>(ALLOWED);
        heard.addAll(WATCHED);
        info.packageNames = heard.toArray(new String[0]);
        setServiceInfo(info);
        running = this;
        main.post(tending);
        Thread courier = new Thread(this::carry, "clank-courier");
        courier.setDaemon(true);
        courier.start();
    }

    // ---- Taking requests from the display server ----
    //
    // Android keeps this service running while other apps are in front, which
    // it does not promise the display's page: with a film playing full screen
    // it has stopped the page altogether. So the service asks the server
    // itself what Clank wants done on the tablet, does it, and sends the
    // answer back. The address is the one the display was given.

    private static final int WAIT_FOR_SERVER_MS = 40000;
    private static final int RETRY_MS = 5000;

    private String server() {
        // Where MainActivity keeps the address it was given, if it was asked for one.
        String address = getSharedPreferences("MainActivity", MODE_PRIVATE).getString(MainActivity.ADDRESS, BuildConfig.DEFAULT_URL);
        return address.endsWith("/") ? address : address + "/";
    }

    /** Ask for the next request, do it, answer, for as long as the service runs. */
    private void carry() {
        while (running == this) {
            try {
                JSONObject ask = next();
                if (ask != null) {
                    send(new JSONObject().put("id", ask.optString("id")).put("result", perform(ask)));
                }
            } catch (IOException | JSONException | RuntimeException failed) {
                // The server is away, or the address is not set yet: try again shortly.
                SystemClock.sleep(RETRY_MS);
            }
        }
    }

    /** The next request, or null if none came while waiting. */
    private JSONObject next() throws IOException, JSONException {
        HttpURLConnection link = (HttpURLConnection) new URL(server() + "api/shell/next").openConnection();
        try {
            link.setConnectTimeout(10000);
            link.setReadTimeout(WAIT_FOR_SERVER_MS);
            if (link.getResponseCode() != 200) {
                if (link.getResponseCode() != 204) {
                    throw new IOException("The server answered " + link.getResponseCode());
                }
                return null;
            }
            ByteArrayOutputStream body = new ByteArrayOutputStream();
            try (InputStream in = link.getInputStream()) {
                byte[] piece = new byte[4096];
                for (int read = in.read(piece); read >= 0; read = in.read(piece)) {
                    body.write(piece, 0, read);
                }
            }
            return new JSONObject(body.toString("UTF-8"));
        } finally {
            link.disconnect();
        }
    }

    private void send(JSONObject answer) throws IOException {
        HttpURLConnection link = (HttpURLConnection) new URL(server() + "api/shell/answer").openConnection();
        try {
            link.setConnectTimeout(10000);
            link.setReadTimeout(10000);
            link.setRequestMethod("POST");
            link.setRequestProperty("Content-Type", "application/json");
            link.setDoOutput(true);
            try (OutputStream out = link.getOutputStream()) {
                out.write(answer.toString().getBytes(StandardCharsets.UTF_8));
            }
            link.getResponseCode();
        } finally {
            link.disconnect();
        }
    }

    /** Do what was asked. The result is what goes back to Clank's tool. */
    private Object perform(JSONObject ask) throws JSONException {
        String app = ask.optString("package");
        int item = ask.optInt("item", -1);
        switch (ask.optString("action")) {
            case "list_apps": return Apps.list(this);
            case "open_app": return Apps.open(this, app);
            case "open_link": return Apps.openLink(this, ask.optString("url"), app);
            case "link_apps": return Apps.linkApps(this, ask.optString("url"));
            case "search_app": return Apps.search(this, app, ask.optString("query"));
            case "app_look": return new JSONObject(look());
            case "app_tap": return tap(item);
            case "app_type": return type(item, ask.optString("text"));
            case "app_scroll": return scroll(ask.optString("direction"), item);
            case "app_back": return back();
            case "app_picture": return new JSONObject(picture(ask.optBoolean("overlay")));
            case "app_touch": return touch(ask.optDouble("x", -1), ask.optDouble("y", -1),
                    ask.optDouble("to_x", -1), ask.optDouble("to_y", -1), ask.optBoolean("overlay"));
            default: return "refused";
        }
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        running = null;
        main.post(() -> {
            closePanel();
            removeBubble();
        });
        return super.onUnbind(intent);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Nothing is done unasked; the screen is read only when Clank looks.
    }

    @Override
    public void onInterrupt() {}

    /** The allowed app in front, or null when what is in front is not one. */
    private AccessibilityNodeInfo allowedAppInFront() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null || !ALLOWED.contains(String.valueOf(root.getPackageName()))) {
            return null;
        }
        return root;
    }

    /**
     * What is on screen in the allowed app in front, as JSON:
     * {"app": package, "items": [{"n": number, "text": label, "kind": "button" | "field" | "text"}]}.
     * In any other app: {"app": package, "refused": true}.
     */
    synchronized String look() throws JSONException {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        String app = root == null ? "" : String.valueOf(root.getPackageName());
        JSONObject seen = new JSONObject().put("app", app);
        listed.clear();
        if (root == null || !ALLOWED.contains(app)) {
            return seen.put("refused", true).toString();
        }
        JSONArray items = new JSONArray();
        lookUntil = SystemClock.uptimeMillis() + MAX_LOOK_MS;
        list(root, items, 0);
        if (SystemClock.uptimeMillis() >= lookUntil) {
            // The app was slow to say what it shows; this is as far as the look got.
            seen.put("partial", true);
        }
        return seen.put("items", items).toString();
    }

    /** The longest side of a picture sent to Clank, and how hard it is squeezed. */
    private static final int PICTURE_SIDE = 1600;
    private static final int PICTURE_QUALITY = 80;
    private static final long PICTURE_WAIT_MS = 4000;
    /** How long the button and panel are given to leave the screen. */
    private static final long OVERLAY_SETTLE_MS = 250;

    /** The app whose window is in front. This service's own button and
     *  panel are not apps' windows, so they do not count. */
    private String appInFront() {
        try {
            for (AccessibilityWindowInfo window : getWindows()) {
                if (window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION) {
                    AccessibilityNodeInfo root = window.getRoot();
                    if (root != null) {
                        return String.valueOf(root.getPackageName());
                    }
                }
            }
        } catch (RuntimeException unknown) {
            // Fall back to the window Android calls active.
        }
        AccessibilityNodeInfo root = getRootInActiveWindow();
        String active = root == null ? "" : String.valueOf(root.getPackageName());
        // With no app's window to read (a game or a film may give none for a
        // moment), the active window can be this service's own panel, which
        // a person has just touched. That says nothing about the app under it.
        return active.equals(getPackageName()) ? "" : active;
    }

    /** The app a picture or a touch would land in: the one in front, or,
     *  when that cannot be told for a moment, the one the button is over. */
    private String appBelow() {
        String front = appInFront();
        return front.isEmpty() ? under : front;
    }

    // ---- Over the game ----
    //
    // A small round button that sits over a WATCHED app or a streaming app
    // while it is in front, and a panel it opens and closes: a page from the
    // display server. Over the game it shows the battle's dashboard and asks
    // Clank to scout; over a stream it shows the sports dashboard, with the
    // others a tap away. The user agreed to the first on 23 November 2026,
    // and then to the second. Everything here runs on the main thread.

    /** The pages the panel shows, on the display server, and how much of the
     *  screen's width it takes, from the right: over a game, and over a stream. */
    private static final String GAME_PAGE = "client/overlay.html?dashboard=champions&tab=Battle";
    private static final String STREAM_PAGE = "client/overlay.html?dashboard=sports&choose=1";
    private static final float GAME_SHARE = 0.6f;
    private static final float STREAM_SHARE = 0.42f;
    private static final long TEND_EVERY_MS = 1500;
    /** The app the button is over now, or "" when it is not showing. */
    private String under = "";
    /** How many looks in a row have found a different app in front. One look
     *  can be wrong while a window is changing, so the panel is only taken
     *  away on the second. */
    private int elsewhere;

    private final Handler main = new Handler(Looper.getMainLooper());
    private View bubble;
    private WebView panel;
    private WindowManager.LayoutParams bubblePlace;

    /** Show the button while the game is in front, and take it and the panel
     *  away as soon as it is not. */
    private final Runnable tending = new Runnable() {
        @Override
        public void run() {
            if (running != Hands.this) {
                return;
            }
            try {
                String front = appInFront();
                boolean wanted = WATCHED.contains(front) || STREAMING.contains(front);
                // Not knowing what is in front changes nothing.
                boolean moved = !front.isEmpty() && !front.equals(under);
                elsewhere = moved ? elsewhere + 1 : 0;
                if (moved && (under.isEmpty() || elsewhere >= 2)) {
                    // A different app: its own panel, or none.
                    closePanel();
                    removeBubble();
                    under = "";
                    elsewhere = 0;
                    if (wanted) {
                        under = front;
                        showBubble();
                    }
                }
            } catch (RuntimeException failed) {
                // A window that could not be added or removed: try again next time.
            }
            main.postDelayed(this, TEND_EVERY_MS);
        }
    };

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private WindowManager.LayoutParams over(int width, int height) {
        // An accessibility overlay: allowed to this service without any other
        // permission, and never given the keyboard.
        return new WindowManager.LayoutParams(width, height,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
    }

    @SuppressLint("ClickableViewAccessibility")
    private void showBubble() {
        if (bubble != null) {
            return;
        }
        TextView button = new TextView(this);
        button.setText("Clank");
        button.setTextSize(11);
        button.setTextColor(Color.WHITE);
        button.setGravity(Gravity.CENTER);
        GradientDrawable round = new GradientDrawable();
        round.setShape(GradientDrawable.OVAL);
        round.setColor(Color.argb(200, 30, 30, 46));
        round.setStroke(dp(2), Color.argb(230, 203, 166, 247));
        button.setBackground(round);
        // Fainter over a film or a match than over a game's menus.
        button.setAlpha(STREAMING.contains(under) ? 0.45f : 1f);
        if (bubblePlace == null) {
            // At the right edge, where the panel opens. Its place is counted
            // from the right, so that it stays there if the screen turns.
            bubblePlace = over(dp(52), dp(52));
            bubblePlace.gravity = Gravity.TOP | Gravity.END;
            bubblePlace.x = dp(6);
            bubblePlace.y = Math.round(getResources().getDisplayMetrics().heightPixels * 0.42f);
        }
        // A tap opens or closes the panel; a drag moves the button out of the way.
        button.setOnTouchListener(new View.OnTouchListener() {
            private float downX;
            private float downY;
            private int startX;
            private int startY;
            private boolean moved;

            @Override
            public boolean onTouch(View view, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downX = event.getRawX();
                        downY = event.getRawY();
                        startX = bubblePlace.x;
                        startY = bubblePlace.y;
                        moved = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        float byX = event.getRawX() - downX;
                        float byY = event.getRawY() - downY;
                        if (moved || Math.hypot(byX, byY) > dp(8)) {
                            moved = true;
                            bubblePlace.x = Math.max(0, startX - Math.round(byX));
                            bubblePlace.y = Math.max(0, startY + Math.round(byY));
                            getSystemService(WindowManager.class).updateViewLayout(view, bubblePlace);
                        }
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (!moved) {
                            if (panel == null) {
                                openPanel();
                            } else {
                                closePanel();
                            }
                        }
                        return true;
                    default:
                        return false;
                }
            }
        });
        getSystemService(WindowManager.class).addView(button, bubblePlace);
        bubble = button;
    }

    private void removeBubble() {
        if (bubble != null) {
            getSystemService(WindowManager.class).removeView(bubble);
            bubble = null;
        }
    }

    /** What the panel's page may ask of this service: only to be closed. */
    private final class PanelBridge {
        @JavascriptInterface
        public void close() {
            main.post(Hands.this::closePanel);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void openPanel() {
        if (panel != null) {
            return;
        }
        WebView page = new WebView(this);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setDomStorageEnabled(true);
        page.setBackgroundColor(Color.rgb(30, 30, 46));
        // Links stay in the panel; it only ever shows the display server's pages.
        page.setWebViewClient(new WebViewClient());
        page.addJavascriptInterface(new PanelBridge(), "ClankOverlay");
        DisplayMetrics screen = getResources().getDisplayMetrics();
        boolean stream = STREAMING.contains(under);
        WindowManager.LayoutParams place = over(Math.round(screen.widthPixels * (stream ? STREAM_SHARE : GAME_SHARE)), WindowManager.LayoutParams.MATCH_PARENT);
        place.gravity = Gravity.TOP | Gravity.END;
        getSystemService(WindowManager.class).addView(page, place);
        page.loadUrl(server() + (stream ? STREAM_PAGE : GAME_PAGE));
        panel = page;
        // The button moves to the panel's outer edge while it is open, so
        // that it is not hidden behind it and still closes it.
        bubbleHome = bubblePlace.x;
        moveBubble(Math.max(bubblePlace.x, place.width + dp(6)));
    }

    /** Where the button was before the panel opened, to put it back. */
    private int bubbleHome = -1;

    private void moveBubble(int fromRight) {
        if (bubble != null && bubblePlace != null) {
            bubblePlace.x = fromRight;
            getSystemService(WindowManager.class).updateViewLayout(bubble, bubblePlace);
        }
    }

    private void closePanel() {
        if (panel != null) {
            getSystemService(WindowManager.class).removeView(panel);
            panel.destroy();
            panel = null;
            if (bubbleHome >= 0) {
                moveBubble(bubbleHome);
                bubbleHome = -1;
            }
        }
    }

    /** Hide the button and panel, or put them back: so that a picture shows
     *  the game alone, and a touch meant for the game lands on it. */
    private void overlaysShown(boolean shown) {
        main.post(() -> {
            int how = shown ? View.VISIBLE : View.INVISIBLE;
            if (bubble != null) {
                bubble.setVisibility(how);
            }
            if (panel != null) {
                panel.setVisibility(how);
            }
        });
    }

    /**
     * A picture of the screen while an app in WATCHED is in front, as JSON:
     * {"app": package, "picture": a JPEG in base64}. In any other app, or if
     * another app came to the front while it was being taken:
     * {"app": package, "refused": true}. Android allows about one a second;
     * one asked for sooner comes back as {"app": package, "failed": true}.
     */
    @TargetApi(Build.VERSION_CODES.R)
    String picture(boolean withOverlay) throws JSONException {
        String app = appBelow();
        JSONObject seen = new JSONObject().put("app", app);
        if (!WATCHED.contains(app) || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return seen.put("refused", true).toString();
        }
        final String[] made = new String[1];
        final CountDownLatch done = new CountDownLatch(1);
        // The picture is of the game, without this service's own button and
        // panel, unless they were asked for (to check how they look).
        if (!withOverlay) {
            overlaysShown(false);
            SystemClock.sleep(OVERLAY_SETTLE_MS);
        }
        takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
            @Override
            public void onSuccess(ScreenshotResult shot) {
                try (HardwareBuffer buffer = shot.getHardwareBuffer()) {
                    Bitmap taken = Bitmap.wrapHardwareBuffer(buffer, shot.getColorSpace());
                    Bitmap plain = taken == null ? null : taken.copy(Bitmap.Config.ARGB_8888, false);
                    if (plain != null) {
                        float shrink = Math.min(1f, PICTURE_SIDE / (float) Math.max(plain.getWidth(), plain.getHeight()));
                        Bitmap sized = Bitmap.createScaledBitmap(plain,
                                Math.round(plain.getWidth() * shrink), Math.round(plain.getHeight() * shrink), true);
                        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                        sized.compress(Bitmap.CompressFormat.JPEG, PICTURE_QUALITY, bytes);
                        made[0] = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
                    }
                } catch (RuntimeException failed) {
                    // No picture this time.
                } finally {
                    done.countDown();
                }
            }

            @Override
            public void onFailure(int code) {
                done.countDown();
            }
        });
        try {
            done.await(PICTURE_WAIT_MS, TimeUnit.MILLISECONDS);
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        }
        overlaysShown(true);
        // What was in front when the picture was taken must still be the game.
        String after = appBelow();
        if (!WATCHED.contains(after)) {
            return new JSONObject().put("app", after).put("refused", true).toString();
        }
        if (made[0] == null) {
            return seen.put("failed", true).toString();
        }
        return seen.put("picture", made[0]).toString();
    }

    /**
     * Touch a point on the screen while an app in WATCHED is in front, or
     * slide from it to a second point. Each is a share of the screen from 0
     * to 1, across and down, so it does not matter what size the picture was.
     */
    synchronized String touch(double x, double y, double toX, double toY, boolean onOverlay) {
        if (!WATCHED.contains(appBelow())) {
            return "outside";
        }
        if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) {
            return "refused";
        }
        DisplayMetrics screen = new DisplayMetrics();
        getSystemService(android.view.WindowManager.class).getDefaultDisplay().getRealMetrics(screen);
        Path path = new Path();
        path.moveTo((float) (x * (screen.widthPixels - 1)), (float) (y * (screen.heightPixels - 1)));
        boolean slide = toX >= 0 && toX <= 1 && toY >= 0 && toY <= 1;
        if (slide) {
            path.lineTo((float) (toX * (screen.widthPixels - 1)), (float) (toY * (screen.heightPixels - 1)));
        }
        // The touch is for the game, not for the button or panel over it,
        // unless it was asked to land on them (to try them out).
        if (!onOverlay) {
            overlaysShown(false);
            SystemClock.sleep(OVERLAY_SETTLE_MS);
        }
        boolean sent = gesture(path, slide ? 400 : 60);
        if (!onOverlay) {
            SystemClock.sleep(slide ? 600 : 250);
            overlaysShown(true);
        }
        return sent ? "ok" : "gone";
    }

    private void list(AccessibilityNodeInfo node, JSONArray items, int depth) throws JSONException {
        if (node == null || depth > MAX_DEPTH || listed.size() >= MAX_ITEMS || SystemClock.uptimeMillis() >= lookUntil) {
            return;
        }
        if (!node.isVisibleToUser()) {
            return;
        }
        String label = labelOf(node);
        if (!label.isEmpty() || node.isEditable()) {
            JSONObject item = new JSONObject().put("n", listed.size()).put("text", label);
            item.put("kind", node.isEditable() ? "field" : pressable(node) != null ? "button" : "text");
            if (node.isSelected() || node.isChecked()) {
                item.put("chosen", true);
            }
            items.put(item);
            listed.add(node);
        }
        for (int index = 0; index < node.getChildCount(); index++) {
            list(node.getChild(index), items, depth + 1);
        }
    }

    private static String labelOf(AccessibilityNodeInfo node) {
        if (node.isPassword()) {
            return "";
        }
        CharSequence words = node.getText() != null ? node.getText() : node.getContentDescription();
        String label = words == null ? "" : words.toString().trim();
        return label.length() > MAX_LABEL ? label.substring(0, MAX_LABEL) : label;
    }

    /** The node a tap on this one lands on: itself or the nearest thing around it that can be pressed. */
    private static AccessibilityNodeInfo pressable(AccessibilityNodeInfo node) {
        for (int steps = 0; node != null && steps < MAX_DEPTH; steps++) {
            if (node.isClickable()) {
                return node;
            }
            node = node.getParent();
        }
        return null;
    }

    private static boolean neverPressed(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > MAX_DEPTH) {
            return false;
        }
        String label = labelOf(node);
        if (NEVER_PRESSED.matcher(label).find()) {
            return true;
        }
        boolean everyday = EVERYDAY.contains(String.valueOf(node.getPackageName()));
        if (everyday && NEVER_PRESSED_EVERYDAY.matcher(label).find()) {
            return true;
        }
        for (int index = 0; index < node.getChildCount(); index++) {
            if (neverPressed(node.getChild(index), depth + 1)) {
                return true;
            }
        }
        return false;
    }

    /** One of the last look's items, if it is still on screen in an allowed app. */
    private AccessibilityNodeInfo item(int number) {
        if (allowedAppInFront() == null || number < 0 || number >= listed.size()) {
            return null;
        }
        AccessibilityNodeInfo node = listed.get(number);
        boolean still = node.refresh() && ALLOWED.contains(String.valueOf(node.getPackageName()));
        return still ? node : null;
    }

    /** Press an item from the last look. "ok", "gone" (look again), "refused" or "outside". */
    synchronized String tap(int number) {
        if (allowedAppInFront() == null) {
            return "outside";
        }
        AccessibilityNodeInfo node = item(number);
        if (node == null) {
            return "gone";
        }
        AccessibilityNodeInfo target = pressable(node);
        if (neverPressed(target != null ? target : node, 0)) {
            return "refused";
        }
        if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return "ok";
        }
        // Some apps draw their own buttons, which take a touch but no click.
        Rect place = new Rect();
        node.getBoundsInScreen(place);
        Path touch = new Path();
        touch.moveTo(place.centerX(), place.centerY());
        return gesture(touch, 60) ? "ok" : "gone";
    }

    /** Put words in a field from the last look, a search box say. Never a password. */
    synchronized String type(int number, String words) {
        if (allowedAppInFront() == null) {
            return "outside";
        }
        AccessibilityNodeInfo node = item(number);
        if (node == null) {
            return "gone";
        }
        if (!node.isEditable() || node.isPassword()) {
            return "refused";
        }
        Bundle given = new Bundle();
        given.putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                words.length() > MAX_TYPED ? words.substring(0, MAX_TYPED) : words);
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, given) ? "ok" : "gone";
    }

    /**
     * Slide what is on screen to see more: "down" shows what is further down,
     * "right" what is further right, and so on. Starting on an item from the
     * last look moves the row or list it is in; -1 starts mid-screen.
     */
    synchronized String scroll(String direction, int number) {
        if (allowedAppInFront() == null) {
            return "outside";
        }
        DisplayMetrics screen = getResources().getDisplayMetrics();
        float x = screen.widthPixels / 2f;
        float y = screen.heightPixels / 2f;
        AccessibilityNodeInfo node = item(number);
        if (node != null) {
            Rect place = new Rect();
            node.getBoundsInScreen(place);
            x = place.centerX();
            y = place.centerY();
        }
        float across = screen.widthPixels * 0.35f;
        float along = screen.heightPixels * 0.35f;
        Path slide = new Path();
        slide.moveTo(x, y);
        // The finger moves the opposite way to what comes into view.
        switch (direction) {
            case "down": slide.lineTo(x, Math.max(1, y - along)); break;
            case "up": slide.lineTo(x, Math.min(screen.heightPixels - 1, y + along)); break;
            case "right": slide.lineTo(Math.max(1, x - across), y); break;
            case "left": slide.lineTo(Math.min(screen.widthPixels - 1, x + across), y); break;
            default: return "refused";
        }
        return gesture(slide, 300) ? "ok" : "gone";
    }

    /** Android's Back, while an allowed app is in front. */
    synchronized String back() {
        if (allowedAppInFront() == null) {
            return "outside";
        }
        return performGlobalAction(GLOBAL_ACTION_BACK) ? "ok" : "gone";
    }

    private boolean gesture(Path path, int milliseconds) {
        GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(path, 0, milliseconds);
        return dispatchGesture(new GestureDescription.Builder().addStroke(stroke).build(), null, null);
    }
}
