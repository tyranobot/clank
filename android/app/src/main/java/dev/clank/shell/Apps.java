package dev.clank.shell;

import android.app.SearchManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.MediaStore;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * The tablet's other apps: which are installed, and opening one, or a link or
 * a search in one. Used by the page (through window.ClankShell) and by the
 * accessibility service, which can do the same while the page is not running.
 */
final class Apps {
    private Apps() {}

    /** The apps that can be opened: [{"name": ..., "package": ...}]. */
    static JSONArray list(Context context) {
        PackageManager packages = context.getPackageManager();
        Intent launchable = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        JSONArray apps = new JSONArray();
        for (ResolveInfo info : packages.queryIntentActivities(launchable, 0)) {
            if (context.getPackageName().equals(info.activityInfo.packageName)) {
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
        return apps;
    }

    /** Open an installed app by its package name. False if it is not installed. */
    static boolean open(Context context, String packageName) {
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(packageName);
        return launch != null && start(context, launch);
    }

    /** Open a link: in the named app if one is given, whatever Android would
     *  have chosen, otherwise in whichever app handles it. */
    static boolean openLink(Context context, String link, String packageName) {
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(link));
        if (packageName != null && !packageName.isEmpty()) {
            view.setPackage(packageName);
        }
        return start(context, view);
    }

    /** The apps that say this link in particular is theirs, by package name.
     *  Browsers, which take every link, are left out, so an empty list means
     *  the link would open as a web page. */
    static JSONArray linkApps(Context context, String link) {
        Set<String> browsers = new HashSet<>(takers(context, Uri.parse("https://example.invalid/")));
        JSONArray apps = new JSONArray();
        for (String taker : takers(context, Uri.parse(link))) {
            if (!browsers.contains(taker)) {
                apps.put(taker);
            }
        }
        return apps;
    }

    private static Set<String> takers(Context context, Uri link) {
        Intent view = new Intent(Intent.ACTION_VIEW, link).addCategory(Intent.CATEGORY_BROWSABLE);
        Set<String> found = new LinkedHashSet<>();
        for (ResolveInfo info : context.getPackageManager().queryIntentActivities(view, PackageManager.MATCH_ALL)) {
            found.add(info.activityInfo.packageName);
        }
        return found;
    }

    /** Open an app on its results for a search, the way a voice search would.
     *  False if the app offers no such way in. */
    static boolean search(Context context, String packageName, String query) {
        String[] ways = {Intent.ACTION_SEARCH, MediaStore.INTENT_ACTION_MEDIA_SEARCH, MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH};
        for (String way : ways) {
            if (start(context, new Intent(way).setPackage(packageName).putExtra(SearchManager.QUERY, query))) {
                return true;
            }
        }
        return false;
    }

    private static boolean start(Context context, Intent intent) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException error) {
            return false;
        }
    }
}
