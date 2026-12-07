package dev.clank.shell;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Keeps Clank's hearing while another app is in front. Android takes the
 * microphone from an app that is out of sight unless it runs a service like
 * this one, which says in the notification shade that it is listening. With
 * it, "Hey Clank" still works while a show is playing.
 *
 * It holds nothing and records nothing itself: the microphone belongs to the
 * display's page, as before. It runs only while the person has hearing turned
 * on with the microphone button on the display, and stops when they turn it
 * off or close Clank.
 */
public class Ears extends Service {
    private static final String CHANNEL = "listening";
    private static final int NOTICE = 1;

    /** Start keeping the microphone. Only works while Clank is in front, which
     *  is when it is asked; anything Android refuses leaves things as they were. */
    static void start(Context context) {
        try {
            context.startService(new Intent(context, Ears.class));
        } catch (RuntimeException refused) {
            // Out of sight, or not allowed on this tablet: he hears only while in front.
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, Ears.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager notices = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(
                CHANNEL, getString(R.string.ears_channel), NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        notices.createNotificationChannel(channel);
        PendingIntent open = PendingIntent.getActivity(
                this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notice = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle(getString(R.string.ears_title))
                .setContentText(getString(R.string.ears_text))
                .setContentIntent(open)
                .setOngoing(true)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                startForeground(NOTICE, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            } else {
                startForeground(NOTICE, notice);
            }
        } catch (RuntimeException refused) {
            // The microphone has not been allowed yet, or Clank is out of sight.
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    /** Clank was swiped away: nothing is left to listen for. */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
