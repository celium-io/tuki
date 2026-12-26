package run.tuki.wear

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Intent
import androidx.concurrent.futures.CallbackToFutureAdapter
import androidx.wear.protolayout.ActionBuilders.AndroidActivity
import androidx.wear.protolayout.ActionBuilders.LaunchAction
import androidx.wear.protolayout.ColorBuilders.argb
import androidx.wear.protolayout.DimensionBuilders.sp
import androidx.wear.protolayout.LayoutElementBuilders.Column
import androidx.wear.protolayout.LayoutElementBuilders.FontStyle
import androidx.wear.protolayout.LayoutElementBuilders.Layout
import androidx.wear.protolayout.LayoutElementBuilders.Text
import androidx.wear.protolayout.ModifiersBuilders.Clickable
import androidx.wear.protolayout.ModifiersBuilders.Modifiers
import androidx.wear.protolayout.ResourceBuilders.Resources
import androidx.wear.protolayout.TimelineBuilders.TimeInterval
import androidx.wear.protolayout.TimelineBuilders.Timeline
import androidx.wear.protolayout.TimelineBuilders.TimelineEntry
import androidx.wear.tiles.RequestBuilders.ResourcesRequest
import androidx.wear.tiles.RequestBuilders.TileRequest
import androidx.wear.tiles.TileBuilders.Tile
import androidx.wear.tiles.TileService
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.data.TimeRange
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceService
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import run.tuki.companion.COUNTS
import run.tuki.companion.Counts
import run.tuki.companion.TTL
import java.time.Instant

class StatusListener : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != COUNTS || !Counts.receive(this, event.data)) return
        TileService.getUpdater(this).requestUpdate(StatusTile::class.java)
        ComplicationDataSourceUpdateRequester.create(this, ComponentName(this, StatusComplication::class.java))
            .requestUpdateAll()
    }
}

class StatusComplication : ComplicationDataSourceService() {
    private fun text(value: String) = PlainComplicationText.Builder(value).build()

    private fun waiting(count: Int?) = ShortTextComplicationData.Builder(
        text(count?.toString() ?: "Tuki"),
        text(if (count == null) "Open Tuki" else "$count awaiting input")
    ).setTitle(text(if (count == null) "Open" else "Waiting"))

    override fun getPreviewData(type: ComplicationType) =
        if (type == ComplicationType.SHORT_TEXT) waiting(2).build() else null

    override fun onComplicationRequest(request: ComplicationRequest, listener: ComplicationRequestListener) {
        val counts = Counts.load(this)
        val builder = waiting(counts?.waiting)
        if (counts != null) builder.setValidTimeRange(TimeRange.before(Instant.ofEpochMilli(counts.updatedAt + TTL)))
        val open = PendingIntent.getActivity(this, 0, Intent(this, WatchActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE)
        listener.onComplicationData(builder.setTapAction(open).build())
    }
}

class StatusTile : TileService() {
    private fun text(label: String, color: Int) = Text.Builder().setText(label)
        .setFontStyle(FontStyle.Builder().setSize(sp(16f)).setColor(argb(color)).build()).build()

    private fun entry(counts: Counts?): TimelineEntry {
        val launch = AndroidActivity.Builder().setPackageName(packageName)
            .setClassName(WatchActivity::class.java.name).build()
        val click = Clickable.Builder().setId("open")
            .setOnClick(LaunchAction.Builder().setAndroidActivity(launch).build()).build()
        val column = Column.Builder().setModifiers(Modifiers.Builder().setClickable(click).build())
            .addContent(text("Tuki", 0xffa4f542.toInt()))
        val entry = TimelineEntry.Builder()
        if (counts == null) {
            column.addContent(text("Open to refresh", 0xfffff8ec.toInt()))
        } else {
            column.addContent(text("${counts.waiting} waiting", 0xffff8755.toInt()))
                .addContent(text("${counts.running} running", 0xfffff8ec.toInt()))
                .addContent(text("${counts.completed} done", 0xfffff8ec.toInt()))
            entry.setValidity(TimeInterval.Builder().setStartMillis(counts.updatedAt)
                .setEndMillis(counts.updatedAt + TTL).build())
        }
        return entry.setLayout(Layout.Builder().setRoot(column.build()).build()).build()
    }

    override fun onTileRequest(requestParams: TileRequest) = CallbackToFutureAdapter.getFuture<Tile> {
        val timeline = Timeline.Builder().addTimelineEntry(entry(null))
        Counts.load(this)?.let { counts -> timeline.addTimelineEntry(entry(counts)) }
        it.set(Tile.Builder().setResourcesVersion("1").setTileTimeline(timeline.build()).build())
        "Tuki activity"
    }

    override fun onTileResourcesRequest(requestParams: ResourcesRequest) =
        CallbackToFutureAdapter.getFuture<Resources> {
            it.set(Resources.Builder().setVersion("1").build())
            "Tuki resources"
        }
}
