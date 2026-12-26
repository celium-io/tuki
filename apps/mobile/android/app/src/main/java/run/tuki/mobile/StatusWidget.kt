package run.tuki.mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.format.DateFormat
import android.widget.RemoteViews
import run.tuki.companion.Counts
import run.tuki.companion.TTL
import java.util.Date

class StatusWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = update(context)

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
        update(context)

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == EXPIRE) update(context) else super.onReceive(context, intent)
    }

    companion object {
        private const val EXPIRE = "run.tuki.mobile.STATUS_EXPIRED"

        fun update(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, StatusWidget::class.java))
            if (ids.isEmpty()) return
            val counts = Counts.load(context)
            val launch = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE)
            for (id in ids) {
                val view = RemoteViews(context.packageName, R.layout.status)
                view.setOnClickPendingIntent(R.id.status_panel, launch)
                if (counts != null) {
                    val options = manager.getAppWidgetOptions(id)
                    val tall = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT) >= 100
                    val time = DateFormat.getTimeFormat(context).format(Date(counts.updatedAt))
                    view.setTextViewText(R.id.status_title, "Tuki · $time")
                    val text = "${counts.waiting} waiting\n${counts.running} running"
                    view.setTextViewText(R.id.status_text, if (tall) "$text\n${counts.completed} done" else text)
                } else {
                    view.setTextViewText(R.id.status_text, "Open to refresh")
                }
                manager.updateAppWidget(id, view)
            }
            val expiry = PendingIntent.getBroadcast(context, 0, Intent(context, StatusWidget::class.java)
                .setAction(EXPIRE), PendingIntent.FLAG_IMMUTABLE)
            val alarms = context.getSystemService(AlarmManager::class.java)
            if (counts == null) alarms.cancel(expiry)
            else alarms.set(AlarmManager.RTC, counts.updatedAt + TTL, expiry)
        }
    }
}
