package com.dalilalmohami.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/* بعد إعادة تشغيل الهاتف ولا تحديث الابليكاسيو ولا تبديل الساعة،
   كنعاودو جدولة تنبيهات الجلسات من آخر حمولة محفوظة. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        ReminderScheduler.reschedule(ctx);
    }
}
