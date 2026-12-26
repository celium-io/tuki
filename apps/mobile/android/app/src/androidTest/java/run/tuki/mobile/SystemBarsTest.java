package run.tuki.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class SystemBarsTest {
    @Test
    public void workspaceThemeStopsAtBothSystemBars() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            checkScreen(scenario, "center phone", "light");
            checkScreen(scenario, "center phone", "dark");
            checkScreen(scenario, "pair-phone", "light");
            checkScreen(scenario, "pair-phone", "dark");
        }
    }

    // Exercise the bundled styles in the real WebView without pairing with a host.
    private static void checkScreen(ActivityScenario<MainActivity> scenario, String classes, String theme)
        throws Exception {
        String script = "(() => {" +
            "const screen = document.querySelector('#root > .pair-phone, #root > .phone');" +
            "if (!screen) return false;" +
            "screen.replaceChildren();" +
            "screen.className = '" + classes + "';" +
            "document.documentElement.dataset.theme = '" + theme + "';" +
            "return true; })()";
        CompletableFuture<Bitmap> frame = new CompletableFuture<>();
        scenario.onActivity(activity -> render(activity.getBridge().getWebView(), script, frame));
        Bitmap strip = frame.get(15, TimeUnit.SECONDS);
        String label = theme + " " + classes;
        assertEquals(label + " content", theme.equals("light"),
            Color.luminance(strip.getPixel(0, strip.getHeight() / 2)) > 0.5);
        assertEquals(label + " status bar", 0xff080b16, strip.getPixel(0, 1));
        assertEquals(label + " navigation bar", 0xff080b16, strip.getPixel(0, strip.getHeight() - 2));
    }

    private static void render(WebView web, String script, CompletableFuture<Bitmap> frame) {
        web.evaluateJavascript(script, ready -> {
            if (!"true".equals(ready)) {
                web.postDelayed(() -> render(web, script, frame), 50);
                return;
            }
            web.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long id) {
                    // Include native padding on WebViews that do not expose safe-area insets.
                    View root = web.getRootView();
                    Bitmap strip = Bitmap.createBitmap(1, root.getHeight(), Bitmap.Config.ARGB_8888);
                    Canvas canvas = new Canvas(strip);
                    canvas.translate(-root.getWidth() / 2, 0);
                    root.draw(canvas);
                    frame.complete(strip);
                }
            });
        });
    }

    @Test
    public void darkAppKeepsLightIconsWithALightSystemTheme() {
        int previousMode = AppCompatDelegate.getDefaultNightMode();
        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_NO);
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            // Capacitor applies SystemBars asynchronously after the activity starts.
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            scenario.onActivity(activity -> {
                Window window = activity.getWindow();
                WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
                assertFalse("Expected light status bar icons", bars.isAppearanceLightStatusBars());
                assertFalse("Expected light navigation bar icons", bars.isAppearanceLightNavigationBars());
            });
        } finally {
            AppCompatDelegate.setDefaultNightMode(previousMode);
        }
    }
}
