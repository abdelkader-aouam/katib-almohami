package com.dalilalmohami.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Calendar;

/* تنبيهات محلية للجلسات: السيت كيصيفط الجلسات الجاية (بعد تسجيل الدخول)
   عبر bridge، وهنا كنجدولو AlarmManager: تنبيه نهار قبل الجلسة
   وتنبيه صباح الجلسة. بلا سيرفر دفع وبلا تكلفة. آخر حمولة كتبقى
   محفوظة باش نعاودو الجدولة بعد إعادة تشغيل الهاتف. */
public class ReminderScheduler {
    static final String PREFS = "reminders";
    static final String KEY_PAYLOAD = "payload";
    static final String KEY_ALARM_IDS = "alarmIds";

    public static void schedule(Context ctx, String payloadJson) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_PAYLOAD, payloadJson == null ? "" : payloadJson).apply();
        reschedule(ctx);
    }

    public static void reschedule(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        // إلغاء التنبيهات القديمة كاملة قبل إعادة الجدولة
        String oldIds = prefs.getString(KEY_ALARM_IDS, "");
        if (oldIds != null && !oldIds.isEmpty()) {
            for (String part : oldIds.split(",")) {
                try {
                    int id = Integer.parseInt(part.trim());
                    PendingIntent pi = pendingIntent(ctx, id, "", "", false);
                    am.cancel(pi);
                    pi.cancel();
                } catch (Exception ignored) { }
            }
        }
        StringBuilder newIds = new StringBuilder();
        try {
            String payload = prefs.getString(KEY_PAYLOAD, "");
            if (payload == null || payload.isEmpty()) {
                prefs.edit().putString(KEY_ALARM_IDS, "").apply();
                return;
            }
            JSONObject root = new JSONObject(payload);
            if (!root.optBoolean("enabled", true)) {
                prefs.edit().putString(KEY_ALARM_IDS, "").apply();
                return;
            }
            boolean dayBefore = root.optBoolean("dayBefore", true);
            boolean weekBefore = root.optBoolean("weekBefore", true);
            int dayBeforeHour = clampHour(root.optInt("dayBeforeHour", 18));
            boolean morning = root.optBoolean("morning", true);
            int morningHour = clampHour(root.optInt("morningHour", 7));
            JSONArray items = root.optJSONArray("items");
            if (items == null) items = new JSONArray();
            long now = System.currentTimeMillis();
            boolean canExact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                String date = it.optString("date", "");
                String time = it.optString("time", "");
                String title = it.optString("title", "جلسة في المحكمة");
                String body = it.optString("body", "");
                int baseId = it.optInt("id", i + 1) * 10;
                Calendar sessionDay = parseDate(date);
                if (sessionDay == null) continue;
                if (weekBefore) {
                    Calendar c = (Calendar) sessionDay.clone();
                    c.add(Calendar.DAY_OF_YEAR, -7);
                    c.set(Calendar.HOUR_OF_DAY, dayBeforeHour);
                    c.set(Calendar.MINUTE, 0); c.set(Calendar.SECOND, 0);
                    if (c.getTimeInMillis() > now) {
                        int id = baseId + 3;
                        setAlarm(am, canExact, c.getTimeInMillis(),
                            pendingIntent(ctx, id, "بعد سيمانة ⚖️ " + title, body, true));
                        appendId(newIds, id);
                    }
                }
                if (dayBefore) {
                    Calendar c = (Calendar) sessionDay.clone();
                    c.add(Calendar.DAY_OF_YEAR, -1);
                    c.set(Calendar.HOUR_OF_DAY, dayBeforeHour);
                    c.set(Calendar.MINUTE, 0); c.set(Calendar.SECOND, 0);
                    if (c.getTimeInMillis() > now) {
                        int id = baseId + 1;
                        setAlarm(am, canExact, c.getTimeInMillis(),
                            pendingIntent(ctx, id, "جلسة غدا ⚖️ " + title, body, true));
                        appendId(newIds, id);
                    }
                }
                if (morning) {
                    Calendar c = (Calendar) sessionDay.clone();
                    c.set(Calendar.HOUR_OF_DAY, morningHour);
                    c.set(Calendar.MINUTE, 0); c.set(Calendar.SECOND, 0);
                    // إلا الجلسة بكري، التنبيه يكون ساعة قبلها على الأقل
                    int[] hm = parseTime(time);
                    if (hm != null) {
                        Calendar sess = (Calendar) sessionDay.clone();
                        sess.set(Calendar.HOUR_OF_DAY, hm[0]);
                        sess.set(Calendar.MINUTE, hm[1]);
                        long hourBefore = sess.getTimeInMillis() - 60L * 60L * 1000L;
                        if (hourBefore < c.getTimeInMillis() && hourBefore > now)
                            c.setTimeInMillis(hourBefore);
                    }
                    if (c.getTimeInMillis() > now) {
                        int id = baseId + 2;
                        setAlarm(am, canExact, c.getTimeInMillis(),
                            pendingIntent(ctx, id, "جلسة اليوم ⚖️ " + title, body, true));
                        appendId(newIds, id);
                    }
                }
            }
        } catch (Exception ignored) { }
        prefs.edit().putString(KEY_ALARM_IDS, newIds.toString()).apply();
    }

    private static void setAlarm(AlarmManager am, boolean canExact, long at, PendingIntent pi) {
        try {
            if (canExact && Build.VERSION.SDK_INT >= 23)
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            else if (Build.VERSION.SDK_INT >= 23)
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            else
                am.set(AlarmManager.RTC_WAKEUP, at, pi);
        } catch (SecurityException e) {
            // بلا إذن exact: تنبيه تقريبي خير من والو
            try { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi); }
            catch (Exception ignored) { }
        }
    }

    static PendingIntent pendingIntent(Context ctx, int id, String title, String body,
                                       boolean fill) {
        Intent intent = new Intent(ctx, ReminderReceiver.class);
        intent.setAction("com.dalilalmohami.app.REMINDER." + id);
        if (fill) {
            intent.putExtra("id", id);
            intent.putExtra("title", title);
            intent.putExtra("body", body);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, id, intent, flags);
    }

    private static void appendId(StringBuilder sb, int id) {
        if (sb.length() > 0) sb.append(",");
        sb.append(id);
    }

    private static int clampHour(int h) { return Math.max(0, Math.min(23, h)); }

    private static Calendar parseDate(String date) {
        try {
            String[] p = date.split("-");
            if (p.length != 3) return null;
            Calendar c = Calendar.getInstance();
            c.set(Calendar.YEAR, Integer.parseInt(p[0]));
            c.set(Calendar.MONTH, Integer.parseInt(p[1]) - 1);
            c.set(Calendar.DAY_OF_MONTH, Integer.parseInt(p[2]));
            c.set(Calendar.HOUR_OF_DAY, 0); c.set(Calendar.MINUTE, 0);
            c.set(Calendar.SECOND, 0); c.set(Calendar.MILLISECOND, 0);
            return c;
        } catch (Exception e) { return null; }
    }

    private static int[] parseTime(String time) {
        try {
            String[] p = time.split(":");
            if (p.length < 2) return null;
            return new int[]{Integer.parseInt(p[0]), Integer.parseInt(p[1])};
        } catch (Exception e) { return null; }
    }
}
